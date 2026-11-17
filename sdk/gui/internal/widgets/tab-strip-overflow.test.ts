// Tab strip overflow on real widgets: a renderer that lays a strip out as a
// row (50px tabs, a 2px gap, a 24px » button) drives Tabs/TabbedPane and
// DocumentTabs through overflow, the » menu, and selection scrolling in.

import { requiredProperty } from "../../../std/testing/required.ts";
import { required as requiredFixtureValue } from "../../../std/testing/required.ts";
import { widgetKernel } from "../widget-kernel-access.ts";
import { expect, test } from "bun:test";
import { signal } from "../../../std/signal.ts";
import { sourceRows } from "../menu-tree.ts";
import { RecordingRenderer } from "../../widget-kernel.ts";
import { DocumentTabs, type DocumentTab } from "./document-tabs.ts";
import { TabbedPane } from "./tabbed-pane.ts";
import { Segmented } from "./segmented.ts";
import { toolButtonMenuRow, Button } from "./button.ts";
import type { Widget } from "./widget.ts";

const TAB = 50;
const GAP = 2;
const MORE = 24;

class RowRenderer extends RecordingRenderer {
  width = 600;
  strip: Widget | null = null;
  /** DocumentTabs' » sits beside its strip, which shrinks when it shows. */
  beside: (() => Button | null) | null = null;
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
    const strip = requiredFixtureValue(
      this.strip,
      "sdk/gui/internal/widgets/tab-strip-overflow.test.ts requires this.strip",
    );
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
      const width = node instanceof Button ? MORE : TAB;
      if (node.id === id) return { left: x, width };
      x += width + GAP;
    }
    return null;
  }
}

const names = Array.from({ length: 10 }, (_, i) => `t${String(i)}`);

async function menuLabels(button: Button): Promise<string[]> {
  const items = () =>
    sourceRows(
      requiredFixtureValue(
        toolButtonMenuRow(button).items,
        "sdk/gui/internal/widgets/tab-strip-overflow.test.ts requires toolButtonMenuRow(button).items",
      ),
    );
  return (await items()).map((item) => item.label ?? "");
}

async function chooseFromMenu(button: Button, label: string): Promise<void> {
  const items = () =>
    sourceRows(
      requiredFixtureValue(
        toolButtonMenuRow(button).items,
        "sdk/gui/internal/widgets/tab-strip-overflow.test.ts requires toolButtonMenuRow(button).items",
      ),
    );
  const row = (await items()).find((item) => item.label === label);
  return requiredProperty(
    requiredFixtureValue(row, "sdk/gui/internal/widgets/tab-strip-overflow.test.ts requires row"),
    "action",
    "sdk/gui/internal/widgets/tab-strip-overflow.test.ts requires stable method action",
  ).action();
}

function mountPane() {
  const current = signal("t0");
  const changes: string[] = [];
  const pane = new TabbedPane(names.map((value) => ({ value, label: value })))
    .bindValue(current)
    .onChange((value) => {
      current.set(value);
    })
    .onChange((value) => changes.push(value));
  const renderer = new RowRenderer();
  renderer.strip = pane.strip;
  widgetKernel(pane).mount(renderer, "root");
  const resize = (width: number) => {
    renderer.width = width;
    renderer.emit({ type: "resize", id: pane.strip.id, width, height: 30 });
  };
  const button = () => (pane.strip.childNodes as Widget[]).find((node) => node instanceof Button);
  const shown = () =>
    (pane.strip.childNodes as Widget[])
      .filter((node) => !(node instanceof Button) && !node.isHidden())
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
  const button = requiredFixtureValue(
    s.button(),
    "a narrow strip hides the tabs that do not fit behind a » menu requires s.button()",
  );
  expect(button.isHidden()).toBe(false);
  expect(widgetKernel(button).state.semantics.label).toBe("More tabs");
  expect(widgetKernel(button).state.semantics.hasPopup).toBe("menu");
  expect(await menuLabels(button)).toEqual(["t5", "t6", "t7", "t8", "t9"]);

  // Wide again: everything back, the » hides.
  s.resize(600);
  expect(s.shown()).toEqual(names);
  expect(button.isHidden()).toBe(true);
});

test("choosing a hidden tab selects it and scrolls it in", async () => {
  const s = mountPane();
  s.resize(300);
  await chooseFromMenu(
    requiredFixtureValue(
      s.button(),
      "choosing a hidden tab selects it and scrolls it in requires s.button()",
    ),
    "t8",
  );
  expect(s.current.get()).toBe("t8");
  expect(s.changes).toEqual(["t8"]);
  expect(s.shown()).toEqual(["t4", "t5", "t6", "t7", "t8"]);
  expect(
    await menuLabels(
      requiredFixtureValue(
        s.button(),
        "choosing a hidden tab selects it and scrolls it in requires s.button()",
      ),
    ),
  ).toEqual(["t0", "t1", "t2", "t3", "t9"]);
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
  const tabs = new Segmented(
    names.map((value) => ({ value, label: value })),
    { variant: "strip" },
  )
    .bindValue(current)
    .onChange((value) => {
      current.set(value);
    });
  const renderer = new RowRenderer();
  renderer.strip = tabs;
  widgetKernel(tabs).mount(renderer, "root");
  renderer.width = 200;
  renderer.emit({ type: "resize", id: tabs.id, width: 200, height: 30 });
  const button = (tabs.childNodes as Widget[]).find((n) => n instanceof Button) as Button;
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
    .onActivate((id) => {
      active.set(id);
    });
  const bar = docs.childNodes[0] as Widget;
  const strip = bar.childNodes[0] as Widget;
  const renderer = new RowRenderer();
  renderer.width = 300;
  renderer.strip = strip;
  const button = () => bar.childNodes.find((n): n is Button => n instanceof Button) ?? null;
  renderer.beside = button;
  widgetKernel(docs).mount(renderer, "root");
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
  expect(bar.childNodes.indexOf(button())).toBe(1);
  const items = await sourceRows(
    requiredFixtureValue(
      toolButtonMenuRow(button()).items,
      "DocumentTabs shows its active tab and lists the hidden ones beside the strip requires toolButtonMenuRow(button()).items",
    ),
  );
  expect(items.map((item) => item.label)).toEqual(["t0", "t1", "t2", "t3", "t4"]);
  expect(items[0].iconName).toBe("file");

  const tabMenuItem = requiredFixtureValue(items[2], "third hidden tab menu item");
  const actionCompletion = requiredProperty(
    tabMenuItem,
    "action",
    "DocumentTabs shows its active tab and lists the hidden ones beside the strip requires stable method action",
  ).action();
  expect(active.get()).toBe("t2");
  expect(shown()).toEqual(["t2", "t3", "t4", "t5", "t6"]);

  await actionCompletion;
});
