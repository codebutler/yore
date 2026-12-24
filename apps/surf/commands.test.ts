import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { RecordingRenderer, type WidgetNode } from "../../sdk/gui/widget-kernel.ts";
import { Window } from "../../sdk/gui/toolkit.ts";
import { DocumentLayout } from "../../sdk/gui/document-layout.ts";
import { createSurfTabPosition, type SurfTabPosition } from "./tabs.ts";
import { buildSurfView, type SurfView } from "./view.ts";

// The address field measures its crumbs to keep the last one in view;
// answer every measurement with an empty box.
class MeasuringRenderer extends RecordingRenderer {
  override command(...args: Parameters<RecordingRenderer["command"]>) {
    const result = super.command(...args);
    if (args[1].type !== "measure" || result.type !== "none") return result;
    return {
      type: "rect" as const,
      rect: { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 },
    };
  }
}

function build(
  renderer: RecordingRenderer = new MeasuringRenderer(),
  calls: string[] = [],
  tabPosition?: SurfTabPosition,
): SurfView {
  const window = new Window({ frame: { name: "surf-commands", noResize: true } });
  const mounted = window.mount(renderer, "surf-commands");
  window.own(() => {
    mounted.unmount();
  });
  let seq = 0;
  return buildSurfView(window, {
    mintId: () => `surf-${String(++seq)}`,
    newWindow: () => void calls.push("new-window"),
    adopt: () => {},
    windowHost: () => {},
    tabPosition,
    onEmpty: () => {},
  });
}

function findLayout(node: WidgetNode): DocumentLayout | null {
  if (node instanceof DocumentLayout) return node;
  for (const child of node.childNodes) {
    const found = findLayout(child);
    if (found) return found;
  }
  return null;
}

function press(
  renderer: RecordingRenderer,
  id: number,
  key: string,
  mods: Partial<{ ctrl: boolean; meta: boolean; shift: boolean; alt: boolean }> = {},
  inText = false,
) {
  return renderer.emit({
    type: "key",
    id,
    kind: "down",
    inText,
    inLocalControl: false,
    key,
    code: key.length === 1 ? `Key${key.toUpperCase()}` : key,
    modifiers: { shift: false, ctrl: false, meta: false, alt: false, ...mods },
    repeat: false,
    composing: false,
  });
}

const IDS = [
  "surf.back",
  "surf.forward",
  "surf.reload",
  "surf.go",
  "surf.new-tab",
  "surf.close-tab",
  "surf.new-window",
  "surf.next-tab",
  "surf.previous-tab",
  "surf.tabs-on-left",
  "surf.console",
  "surf.view-source",
];

test("Surf declares its commands, a title list and the old toolbar as the default slot", () => {
  const win = build().handle.root;
  const ids = win.commands().map((c) => c.id);
  for (const id of IDS) expect(ids).toContain(id);
  expect(win.getTitleCommands()).toEqual([
    "surf.new-tab",
    "surf.new-window",
    "surf.close-tab",
    "separator",
    "surf.next-tab",
    "surf.previous-tab",
    "separator",
    "surf.tabs-on-left",
    "surf.view-source",
    "surf.console",
  ]);
  expect(win.toolbarEntries()).toEqual([
    "surf.back",
    "surf.forward",
    "surf.reload",
    "surf.address",
    "surf.go",
    "surf.activity",
  ]);
  expect(win.toolbarItems().map((i) => i.id)).toEqual(["surf.address", "surf.activity"]);
  // Each item has a glyph of its own in Customize Toolbar's well.
  expect(win.toolbarItems().map((i) => i.getIcon())).toEqual(["link", "globe"]);
  // The globe sits in the slot like any item: no tinted, ruled tile.
  const { paint } = requiredFixtureValue(
    win.toolbarItems()[1].getContent(),
    "Surf declares its commands, a title list and the old toolbar as the default slot requires win.toolbarItems()[1].getContent()",
  ).state;
  expect([paint.background, paint.borderLeft, paint.borderBottom]).toEqual([
    undefined,
    undefined,
    undefined,
  ]);
});

test("labels, icons, groups and chords", () => {
  const win = build().handle.root;
  const spec: Array<[string, string, string | null, string, string[]]> = [
    ["surf.back", "Back", "arrow-left", "Navigate", ["mod+["]],
    ["surf.forward", "Forward", "arrow-right", "Navigate", ["mod+]"]],
    ["surf.reload", "Reload", "reload", "Navigate", ["mod+r", "mod+shift+r"]],
    ["surf.go", "Go", "enter-key", "Navigate", []],
    ["surf.new-tab", "New Tab", null, "Tabs", ["mod+t"]],
    ["surf.close-tab", "Close Tab", null, "Tabs", ["mod+w"]],
    ["surf.new-window", "New Window", null, "Tabs", ["mod+n"]],
    ["surf.next-tab", "Next Tab", null, "Tabs", ["ctrl+tab"]],
    ["surf.previous-tab", "Previous Tab", null, "Tabs", ["ctrl+shift+tab"]],
    ["surf.tabs-on-left", "Tabs on Left", "sidebar", "View", []],
    ["surf.console", "Console", "terminal", "View", ["mod+shift+j"]],
    ["surf.view-source", "View Source", "code", "View", ["mod+u"]],
  ];
  for (const [id, label, icon, group, chords] of spec) {
    const command = requiredFixtureValue(
      win.command(id),
      "labels, icons, groups and chords requires win.command(id)",
    );
    expect([
      command.getLabel(),
      command.getIcon(),
      command.getGroup(),
      command.getShortcuts(),
    ]).toEqual([label, icon, group, chords]);
  }
});

test("Back and Forward are disabled without history, and Close Tab without a tab", async () => {
  const { handle: view } = build();
  const win = view.root;
  expect(
    requiredFixtureValue(
      win.command("surf.back"),
      'Back and Forward are disabled without history, and Close Tab without a tab requires win.command("surf.back")',
    ).isEnabled(),
  ).toBe(false);
  expect(
    requiredFixtureValue(
      win.command("surf.forward"),
      'Back and Forward are disabled without history, and Close Tab without a tab requires win.command("surf.forward")',
    ).isEnabled(),
  ).toBe(false);
  expect(
    requiredFixtureValue(
      win.command("surf.close-tab"),
      'Back and Forward are disabled without history, and Close Tab without a tab requires win.command("surf.close-tab")',
    ).isEnabled(),
  ).toBe(false);
  expect(
    requiredFixtureValue(
      win.command("surf.view-source"),
      'Back and Forward are disabled without history, and Close Tab without a tab requires win.command("surf.view-source")',
    ).isEnabled(),
  ).toBe(false);
  await view.openTab();
  // A blank tab shows a status screen, not a page: no source to show.
  expect(
    requiredFixtureValue(
      win.command("surf.view-source"),
      'Back and Forward are disabled without history, and Close Tab without a tab requires win.command("surf.view-source")',
    ).isEnabled(),
  ).toBe(false);
  expect(
    requiredFixtureValue(
      win.command("surf.close-tab"),
      'Back and Forward are disabled without history, and Close Tab without a tab requires win.command("surf.close-tab")',
    ).isEnabled(),
  ).toBe(true);
});

test("mod+t opens one tab, and plain t typed in the address field opens none", () => {
  const renderer = new MeasuringRenderer();
  const { handle: view } = build(renderer);
  const id = view.root.id;
  press(renderer, id, "t", { ctrl: true });
  expect(view.tabCount()).toBe(1);
  // Typing a letter in the URL field is the field's own.
  press(renderer, id, "t", {}, true);
  expect(view.tabCount()).toBe(1);
  // A chord with a modifier fires even inside a text field.
  press(renderer, id, "t", { ctrl: true }, true);
  expect(view.tabCount()).toBe(2);
});

test("mod+n opens a window once, mod+w closes the front tab once", () => {
  const renderer = new MeasuringRenderer();
  const calls: string[] = [];
  const { handle: view } = build(renderer, calls);
  press(renderer, view.root.id, "n", { ctrl: true });
  expect(calls).toEqual(["new-window"]);
  press(renderer, view.root.id, "t", { ctrl: true });
  press(renderer, view.root.id, "t", { ctrl: true });
  expect(view.tabCount()).toBe(2);
  press(renderer, view.root.id, "w", { ctrl: true });
  expect(view.tabCount()).toBe(1);
});

test("Alt+Arrow is left to the address field, so the caret still moves by word", () => {
  // No command claims an Alt+Arrow chord: Alt chords reach the window even
  // from a text field, so one would take the field's word-by-word caret keys.
  const win = build().handle.root;
  const altArrows = win
    .commands()
    .flatMap((command) => command.getShortcuts())
    .filter((chord) => /alt\+arrow/i.test(chord));
  expect(altArrows).toEqual([]);
  // Back and Forward are ⌘[ and ⌘] instead.
  expect(
    requiredFixtureValue(
      win.command("surf.back"),
      'Alt+Arrow is left to the address field, so the caret still moves by word requires win.command("surf.back")',
    ).getShortcuts(),
  ).toEqual(["mod+["]);
  expect(
    requiredFixtureValue(
      win.command("surf.forward"),
      'Alt+Arrow is left to the address field, so the caret still moves by word requires win.command("surf.forward")',
    ).getShortcuts(),
  ).toEqual(["mod+]"]);
});

test("the titlebar menu is gone from the app and the view", () => {
  const index = readFileSync(new URL("./index.ts", import.meta.url), "utf8");
  expect(index).not.toContain("titleMenu");
  expect(index).not.toContain("installAuxiliaryTitleMenu");
  const view = readFileSync(new URL("./view.ts", import.meta.url), "utf8");
  expect(view).not.toContain("titleMenu");
  expect(view).not.toContain("cx.bindKeys");
});

test("Tabs on Left toggles the document layout, updates checked state, and appears in the tab menu", async () => {
  let stored: unknown = null;
  const pref = createSurfTabPosition(
    () => stored,
    (next) => {
      stored = next;
    },
  );
  const { handle: view } = build(new MeasuringRenderer(), [], pref);
  const win = view.root;
  const layout = requiredFixtureValue(findLayout(win), "expected Surf DocumentLayout");
  const command = requiredFixtureValue(
    win.command("surf.tabs-on-left"),
    "expected surf.tabs-on-left command",
  );
  expect(layout.getTabPosition()).toBe("top");
  expect(command.isChecked()).toBe(false);

  const tab = await view.openTab();
  const menuItem = layout
    .tabMenu(tab.id)
    .items()
    .find((item) => item.getText() === "Tabs on Left");
  expect(menuItem).toBeDefined();
  expect(menuItem?.isChecked()).toBe(false);

  command.run();
  expect(layout.getTabPosition()).toBe("left");
  expect(command.isChecked()).toBe(true);
  expect(stored).toBe("left");
  expect(
    layout
      .tabMenu(tab.id)
      .items()
      .find((item) => item.getText() === "Tabs on Left")
      ?.isChecked(),
  ).toBe(true);

  command.run();
  expect(layout.getTabPosition()).toBe("top");
  expect(command.isChecked()).toBe(false);
  expect(stored).toBe("top");
});
