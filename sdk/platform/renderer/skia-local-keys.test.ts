import { required as requireFixture } from "../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { Command } from "../../gui/commands.ts";
import { mountView } from "../../gui/view.ts";
import { ListView } from "../../gui/internal/widgets/list-view.ts";
import { ToolPalette } from "../../gui/internal/widgets/tool-palette.ts";
import { Tree } from "../../gui/internal/widgets/tree.ts";
import type { Widget } from "../../gui/internal/widgets/widget.ts";
import { Window, windowSystem } from "../../gui/internal/widgets/window.ts";
import { SkiaText } from "./skia-text.ts";
import { SkiaWidgetRenderer } from "./skia-renderer.ts";
import { CORE_FONT_ASSETS } from "../font-assets.ts";
import { themePalette } from "../theme-palette.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});

test("a focused tool-palette cell keeps its own keys but lets a plain command chord through", () => {
  const surface = requireFixture(
    kit.MakeSurface(160, 104),
    "skia-local-keys.test.ts:23: expected kit.MakeSurface(160, 104)",
  );
  const text = new SkiaText(kit, {});
  const renderer = new SkiaWidgetRenderer();
  const root = new Window({
    frame: { name: "palette-keys", noTitlebar: true, noResize: true, width: 160, height: 104 },
  });
  const palette = new ToolPalette()
    .groups([
      {
        items: [
          { id: "pencil", icon: "pencil", label: "Pencil" },
          { id: "brush", icon: "paint-brush", label: "Brush" },
        ],
      },
    ])
    .value("pencil")
    .onPick(() => {});
  root.child(palette);
  const invoked: string[] = [];
  root.mount(renderer, {
    kit,
    surface,
    text,
    scale: 1,
    palette: themePalette("light"),
    environment: {
      typography: { family: "ui", size: 14 },
      metrics: {
        viewportWidth: 160,
        viewportHeight: 104,
        containingWidth: 160,
        containingHeight: 104,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
      },
    },
  });
  const view = mountView(root, (cx) => {
    cx.action("pick-o", () => invoked.push("o"));
    cx.action("delete", () => invoked.push("delete"));
    cx.action("right", () => invoked.push("right"));
    cx.bindKeys({ o: "pick-o", delete: "delete", arrowright: "right" });
    return { root };
  });
  try {
    windowSystem(root).selectInputLead(true);
    windowSystem(root).reveal(false);
    const cell = palette.childNodes[0].childNodes[0].childNodes[0] as unknown as Widget;
    cell.focus();
    const tree = renderer.tree(windowSystem(root).frameId());
    renderer.key(tree, "o");
    renderer.key(tree, "Delete");
    expect(invoked).toEqual(["o", "delete"]);
    // The palette's own roving key is the palette's, not the window's.
    renderer.key(tree, "ArrowRight");
    expect(invoked).toEqual(["o", "delete"]);
  } finally {
    view.dispose();
    text.dispose();
    surface.dispose();
  }
});

const uiFont = new Uint8Array(
  readFileSync(new URL(`../../../${CORE_FONT_ASSETS.ui[0].path}`, import.meta.url)),
);

/** Mounts `content` in a Skia window with plain `+`, Delete and ArrowDown
 *  commands, focuses `focus`, presses `keys` and returns what ran. */
function pressInSkia(
  content: Widget,
  focus: () => Widget,
  keys: readonly string[],
  setup?: (root: Window, invoked: string[]) => void,
): string[] {
  const surface = requireFixture(
    kit.MakeSurface(200, 160),
    "skia-local-keys.test.ts:99: expected kit.MakeSurface(200, 160)",
  );
  const text = new SkiaText(kit, { ui: uiFont, mono: uiFont });
  const renderer = new SkiaWidgetRenderer();
  const root = new Window({
    frame: { name: "list-keys", noTitlebar: true, noResize: true, width: 200, height: 160 },
  });
  root.child(content);
  const invoked: string[] = [];
  root.mount(renderer, {
    kit,
    surface,
    text,
    scale: 1,
    palette: themePalette("light"),
    environment: {
      typography: { family: "ui", size: 14 },
      metrics: {
        viewportWidth: 200,
        viewportHeight: 160,
        containingWidth: 200,
        containingHeight: 160,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
      },
    },
  });
  const view = mountView(root, (cx) => {
    cx.action("zoom-in", () => invoked.push("+"));
    cx.action("delete", () => invoked.push("delete"));
    cx.action("down", () => invoked.push("down"));
    cx.bindKeys({ "+": "zoom-in", delete: "delete", arrowdown: "down" });
    setup?.(root, invoked);
    return { root };
  });
  try {
    windowSystem(root).selectInputLead(true);
    windowSystem(root).reveal(false);
    focus().focus();
    const tree = renderer.tree(windowSystem(root).frameId());
    for (const key of keys) renderer.key(tree, key);
    return invoked;
  } finally {
    view.dispose();
    text.dispose();
    surface.dispose();
  }
}

test("a focused tree keeps its roving keys but lets a plain command chord through", () => {
  const tree = new Tree()
    .nodes([
      { id: "a", label: "A" },
      { id: "b", label: "B" },
    ])
    .value("a");
  expect(pressInSkia(tree, () => tree, ["+", "Delete", "ArrowDown"])).toEqual(["+", "delete"]);
});

test("a focused list keeps its roving keys but lets a plain command chord through", () => {
  const list = new ListView<string>([
    { id: "a", label: "A" },
    { id: "b", label: "B" },
  ]);
  expect(pressInSkia(list, () => list, ["+", "ArrowDown"])).toEqual(["+"]);
});

test("a list whose rows are not choices claims no keys", () => {
  const list = new ListView<string>([{ id: "a", label: "A" }]).picking(false);
  expect(pressInSkia(list, () => list, ["+", "ArrowDown"])).toEqual(["+", "down"]);
});

test("a key a tree's onKeys handler takes does not also run the window's command", () => {
  const removed: string[] = [];
  const tree = new Tree()
    .nodes([{ id: "a", label: "A" }])
    .value("a")
    .onKeys(({ key, preventDefault }) => {
      if (key === "Delete") {
        preventDefault();
        removed.push("a");
      }
    });
  // A window command on the plain Delete chord (Burst's and Wrench's delete
  // commands are) must not run as well.
  const withCommand = (root: Window, invoked: string[]) =>
    void root.addCommand(
      new Command("t.delete", "Delete")
        .shortcut("delete")
        .onRun(() => void invoked.push("cmd-delete")),
    );
  expect(pressInSkia(tree, () => tree, ["Delete", "+"], withCommand)).toEqual(["+"]);
  expect(removed).toEqual(["a"]);
});
