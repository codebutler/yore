// Tab strip overflow on real widgets: a renderer that lays a strip out as a
// row (50px tabs, a 2px gap, a 24px » button) drives Tabs/TabbedPane and
// DocumentTabs through overflow, the » menu, and selection scrolling in.

import { expect, test } from "bun:test";
import { signal } from "../../../std/signal.ts";
import { sourceRows } from "../menu-tree.ts";
import { RecordingRenderer } from "../../widget-kernel.ts";
import { DocumentTabs, type DocumentTab } from "./document-tabs.ts";
import { TabbedPane } from "./tabbed-pane.ts";
import { Tabs } from "./tabs.ts";
import { ToolButton, toolButtonMenuRow } from "./tool-button.ts";
import type { Widget } from "./widget.ts";

const TAB = 50;
const GAP = 2;
const MORE = 24;

class RowRenderer extends RecordingRenderer {
  width = 600;
  strip: Widget | null = null;
  /** DocumentTabs' » sits beside its strip, which shrinks when it shows. */
  beside: (() => ToolButton | null) | null = null;
  override command(
    tree: Parameters<RecordingRenderer["command"]>[0],
    command: Parameters<RecordingRenderer["command"]>[1],
  ) {
    if (command.type === "scroll-to") return { type: "scrolled" as const, moved: false };
    if (command.type === "measure" && this.strip) {
      const rect = this.#rect(command.id);
      if (rect)
        return {
          type: "rect" as const,
          rect: { left: rect.left, right: rect.left + rect.width, width: rect.width },
        } as never;
    }
    return super.command(tree, command);
  }
  #rect(id: number): { left: number; width: number } | null {
    const strip = this.strip!;
    const beside = this.beside?.() ?? null;
    const stripWidth = this.width - (beside && !beside.isHidden() ? MORE : 0);
    if (id === strip.id) return { left: 0, width: stripWidth };
    if (beside && id === beside.id) return { left: stripWidth, width: MORE };
    let x = 0;
    for (const node of strip.childNodes as Widget[]) {
      if (node.isHidden()) {
        if (node.id === id) return { left: x, width: 0 };
        continue;
      }
      const width = node instanceof ToolButton ? MORE : TAB;
      if (node.id === id) return { left: x, width };
      x += width + GAP;
    }
    return null;
  }
}

const names = Array.from({ length: 10 }, (_, i) => `t${i}`);

async function menuLabels(button: ToolButton): Promise<string[]> {
  const items = () => sourceRows(toolButtonMenuRow(button).items!);
  return (await items()).map((item) => item.label ?? "");
}

async function chooseFromMenu(button: ToolButton, label: string): Promise<void> {
  const items = () => sourceRows(toolButtonMenuRow(button).items!);
  const row = (await items()).find((item) => item.label === label);
  row!.action!();
}

function mountPane() {
  const current = signal("t0");
  const changes: string[] = [];
  const pane = new TabbedPane(names.map((value) => ({ value, label: value })))
    .bindValue(current)
    .onChange((value) => current.set(value))
    .onChange((value) => changes.push(value));
  const renderer = new RowRenderer();
  renderer.strip = pane.strip;
  pane.mount(renderer, "root");
  const resize = (width: number) => {
    renderer.width = width;
    renderer.emit({ type: "resize", id: pane.strip.id, width, height: 30 });
  };
  const button = () =>
    (pane.strip.childNodes as Widget[]).find((node) => node instanceof ToolButton) as
      | ToolButton
      | undefined;
  const shown = () =>
    (pane.strip.childNodes as Widget[])
      .filter((node) => !(node instanceof ToolButton) && !node.isHidden())
      .map((node) => names[(pane.strip.childNodes as Widget[]).indexOf(node)]);
  return { current, changes, pane, renderer, resize, button, shown };
}

test("a strip with room shows every tab and has no » button", () => {
  const s = mountPane();
  s.resize(600);
  expect(s.shown()).toEqual(names);
  expect(s.button()).toBeUndefined();
});

test("a narrow strip hides the tabs that do not fit behind a » menu", async () => {
  const s = mountPane();
  // 300 less the » (24 + a 2px gap) leaves 274: five 50px tabs fit.
  s.resize(300);
  expect(s.shown()).toEqual(["t0", "t1", "t2", "t3", "t4"]);
  const button = s.button()!;
  expect(button.isHidden()).toBe(false);
  expect(button.state.semantics.label).toBe("More tabs");
  expect(button.state.semantics.hasPopup).toBe("menu");
  expect(await menuLabels(button)).toEqual(["t5", "t6", "t7", "t8", "t9"]);

  // Wide again: everything back, the » hides.
  s.resize(600);
  expect(s.shown()).toEqual(names);
  expect(button.isHidden()).toBe(true);
});

test("choosing a hidden tab selects it and scrolls it in", async () => {
  const s = mountPane();
  s.resize(300);
  await chooseFromMenu(s.button()!, "t8");
  expect(s.current.get()).toBe("t8");
  expect(s.changes).toEqual(["t8"]);
  expect(s.shown()).toEqual(["t4", "t5", "t6", "t7", "t8"]);
  expect(await menuLabels(s.button()!)).toEqual(["t0", "t1", "t2", "t3", "t9"]);
});

test("selecting past the edge reflows at once, so the tab can take focus", () => {
  const s = mountPane();
  s.resize(300);
  // What an ArrowRight from t4 does: select t5, then focus it.
  s.current.set("t5");
  expect(s.shown()).toEqual(["t1", "t2", "t3", "t4", "t5"]);
  s.current.set("t0");
  expect(s.shown()).toEqual(["t0", "t1", "t2", "t3", "t4"]);
});

test("a plain Tabs strip overflows the same way", async () => {
  const current = signal("t0");
  const tabs = new Tabs(names.map((value) => ({ value, label: value })))
    .bindValue(current)
    .onChange((value) => current.set(value));
  const renderer = new RowRenderer();
  renderer.strip = tabs;
  tabs.mount(renderer, "root");
  renderer.width = 200;
  renderer.emit({ type: "resize", id: tabs.id, width: 200, height: 30 });
  const button = (tabs.childNodes as Widget[]).find((n) => n instanceof ToolButton) as ToolButton;
  // 200 − 26 = 174: three tabs.
  expect(await menuLabels(button)).toEqual(["t3", "t4", "t5", "t6", "t7", "t8", "t9"]);
});

interface Doc extends DocumentTab {
  readonly id: string;
  readonly title: string;
}

test("DocumentTabs shows its active tab and lists the hidden ones beside the strip", async () => {
  const list = signal<readonly Doc[]>(names.map((id) => ({ id, title: id, icon: "file" })));
  const active = signal<string | null>("t9");
  const docs = new DocumentTabs()
    .bindTabs(list)
    .bindActiveTab(active)
    .onActivate((id) => active.set(id));
  const bar = docs.childNodes[0] as Widget;
  const strip = bar.childNodes[0] as Widget;
  const renderer = new RowRenderer();
  renderer.width = 300;
  renderer.strip = strip;
  const button = () =>
    ((bar.childNodes as Widget[]).find((n) => n instanceof ToolButton) as ToolButton) ?? null;
  renderer.beside = button;
  docs.mount(renderer, "root");
  // The reflow runs after mount.
  await Promise.resolve();
  await Promise.resolve();
  const shown = () =>
    (strip.childNodes as Widget[])
      .map((row, i) => (row.isHidden() ? null : names[i]))
      .filter((name) => name !== null);
  // The strip loses the » button's 24px: 276 holds five tabs, ending at t9.
  expect(shown()).toEqual(["t5", "t6", "t7", "t8", "t9"]);
  // The » sits between the strip and the trailing box.
  expect(bar.childNodes.indexOf(button()!)).toBe(1);
  const items = await sourceRows(toolButtonMenuRow(button()!).items!);
  expect(items.map((item) => item.label)).toEqual(["t0", "t1", "t2", "t3", "t4"]);
  expect(items[0].iconName).toBe("file");

  items[2].action!();
  expect(active.get()).toBe("t2");
  expect(shown()).toEqual(["t2", "t3", "t4", "t5", "t6"]);
});
