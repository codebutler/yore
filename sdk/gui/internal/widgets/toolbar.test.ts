import { requiredProperty } from "../../../std/testing/required.ts";
import { required as requiredFixtureValue } from "../../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { RecordingRenderer } from "../../widget-kernel.ts";
import { signal } from "../../../std/signal.ts";
import { Menu, sourceRows } from "../menu-tree.ts";
import { Segmented } from "./segmented.ts";
import { Select } from "./select.ts";
import { Spacer } from "./spacer.ts";
import { toolButtonMenuRow, Button } from "./button.ts";
import { Toolbar } from "./toolbar.ts";
import { ToolbarSeparator } from "./toolbar-separator.ts";
import type { Widget } from "./widget.ts";
import { widgetKernel } from "../widget-kernel-access.ts";

// A renderer that lays a toolbar out: a row from x = 6 with a 4px gap,
// 24px buttons, 1px separators, and a hidden or held widget taking no room.
class RowRenderer extends RecordingRenderer {
  width = 400;
  measures = 0;
  toolbar: Toolbar | null = null;
  override command(
    tree: Parameters<RecordingRenderer["command"]>[0],
    command: Parameters<RecordingRenderer["command"]>[1],
  ) {
    if (command.type === "measure" && this.toolbar) {
      this.measures += 1;
      const rect = this.#rect(command.id);
      if (rect)
        return {
          type: "rect" as const,
          rect: { ...rect, top: 0, bottom: 30, height: 30, right: rect.left + rect.width },
        };
    }
    return super.command(tree, command);
  }
  #rect(id: number): { left: number; width: number } | null {
    const bar = requiredFixtureValue(
      this.toolbar,
      "sdk/gui/internal/widgets/toolbar.test.ts requires this.toolbar",
    );
    if (id === bar.id) return { left: 0, width: this.width };
    let x = 6;
    for (const node of bar.childNodes as Widget[]) {
      if (node.isHidden()) {
        if (node.id === id) return { left: x, width: 0 };
        continue;
      }
      const width = node instanceof ToolbarSeparator ? 1 : node instanceof Spacer ? 0 : 24;
      if (node.id === id) return { left: x, width };
      x += width + 4;
    }
    return null;
  }
}

function setup(width: number) {
  const log: string[] = [];
  const running = signal(false);
  const tool = (name: string) =>
    new Button()
      .look("tool")
      .icon(name)
      .tooltip(name)
      .ariaLabel(name)
      .onClick(() => log.push(name));
  const buttons = ["a", "b", "c", "d", "e", "f"].map(tool);
  const debug = tool("debug").bindVisible(running);
  const toolbar = new Toolbar().children([
    buttons[0],
    buttons[1],
    new ToolbarSeparator(),
    buttons[2],
    debug,
    buttons[3],
    new ToolbarSeparator(),
    buttons[4],
    buttons[5],
  ]);
  const renderer = new RowRenderer();
  renderer.width = width;
  renderer.toolbar = toolbar;
  widgetKernel(toolbar).mount(renderer, "root");
  // The » button exists once the toolbar has overflowed.
  const moreOf = () =>
    (toolbar.childNodes as Widget[]).find(
      (n) => n instanceof Button && widgetKernel(n).state.semantics.label === "More",
    ) as Button | undefined;
  const resize = (w: number) => {
    renderer.width = w;
    renderer.emit({ type: "resize", id: toolbar.id, width: w, height: 30 });
  };
  const shown = () =>
    (toolbar.childNodes as Widget[])
      .filter((n) => n instanceof Button && n !== moreOf() && !n.isHidden())
      .map((n) => widgetKernel(n).state.content.tooltip);
  const overflow = async () => {
    const row = toolButtonMenuRow(
      requiredFixtureValue(moreOf(), "sdk/gui/internal/widgets/toolbar.test.ts requires moreOf()"),
    );
    const items = () =>
      sourceRows(
        requiredFixtureValue(
          row.items,
          "sdk/gui/internal/widgets/toolbar.test.ts requires row.items",
        ),
      );
    return (await items()).map((item) => (item.separator ? "—" : item.label));
  };
  return { log, running, toolbar, renderer, moreOf, resize, shown, overflow, buttons, debug };
}

test("a toolbar with room keeps every button and no » button", () => {
  const s = setup(400);
  s.resize(400);
  expect(s.shown()).toEqual(["a", "b", "c", "d", "e", "f"]);
  // Nothing was added: the toolbar holds exactly the app's children.
  expect(s.toolbar.childNodes).toHaveLength(9);
  expect(s.moreOf()).toBeUndefined();
});

test("a narrow toolbar moves its trailing buttons into the » menu, and back", async () => {
  const s = setup(400);
  // a b | c d | e f ends at 180. At 160 the » (24, a 4px gap, the 6px inset)
  // leaves room up to 125: d (ending at 119) still fits, e does not.
  s.resize(160);
  expect(
    requiredFixtureValue(
      s.moreOf(),
      "a narrow toolbar moves its trailing buttons into the » menu, and back requires s.moreOf()",
    ).isHidden(),
  ).toBe(false);
  expect(s.shown()).toEqual(["a", "b", "c", "d"]);
  expect(await s.overflow()).toEqual(["e", "f"]);
  expect(
    widgetKernel(
      requiredFixtureValue(
        s.moreOf(),
        "a narrow toolbar moves its trailing buttons into the » menu, and back requires s.moreOf()",
      ),
    ).state.semantics.hasPopup,
  ).toBe("menu");

  s.resize(100);
  expect(s.shown()).toEqual(["a", "b"]);
  // The separator before c never trails the toolbar; inside the menu it
  // separates as it did on the bar.
  expect(await s.overflow()).toEqual(["c", "d", "—", "e", "f"]);

  s.resize(400);
  expect(s.shown()).toEqual(["a", "b", "c", "d", "e", "f"]);
  expect(
    requiredFixtureValue(
      s.moreOf(),
      "a narrow toolbar moves its trailing buttons into the » menu, and back requires s.moreOf()",
    ).isHidden(),
  ).toBe(true);
});

test("an overflow row runs its button; an app's own visibility still rules", async () => {
  const s = setup(100);
  s.resize(100);
  // The debug button is app-hidden: not on the bar, not in the menu.
  expect(await s.overflow()).toEqual(["c", "d", "—", "e", "f"]);
  s.running.set(true);
  s.resize(100);
  expect(await s.overflow()).toEqual(["c", "debug", "d", "—", "e", "f"]);
  s.running.set(false);
  expect(await s.overflow()).toEqual(["c", "d", "—", "e", "f"]);
  // Choosing a row presses the (held) button itself.
  const rows = await sourceRows(
    requiredFixtureValue(
      toolButtonMenuRow(
        requiredFixtureValue(
          s.moreOf(),
          "an overflow row runs its button; an app's own visibility still rules requires s.moreOf()",
        ),
      ).items,
      "an overflow row runs its button; an app's own visibility still rules requires toolButtonMenuRow(s.moreOf()!).items",
    ),
  );
  const actionCompletion = requiredProperty(
    requiredFixtureValue(
      rows.find((row) => row.label === "e"),
      'an overflow row runs its button; an app\'s own visibility still rules requires rows.find((row) => row.label === "e")',
    ),
    "action",
    "an overflow row runs its button; an app's own visibility still rules requires stable method action",
  ).action();
  expect(s.log).toEqual(["e"]);
  expect(s.shown()).toEqual(["a", "b"]);
  s.resize(400);
  expect(s.debug.isHidden()).toBe(true);
  expect(s.shown()).toEqual(["a", "b", "c", "d", "e", "f"]);

  await actionCompletion;
});

test("buttons overflow past non-overflowable controls and fall back to horizontal scroll when still too wide", async () => {
  const renderer = new RowRenderer();
  const select = new Select();
  const a = new Button().look("tool").icon("a").tooltip("a");
  const b = new Button().look("tool").icon("b").tooltip("b");
  const toolbar = new Toolbar().children([a, b, select]);
  renderer.toolbar = toolbar;
  renderer.width = 40;
  widgetKernel(toolbar).mount(renderer, "root");
  renderer.emit({ type: "resize", id: toolbar.id, width: 40, height: 30 });
  // Both buttons overflow past the trailing select into the » menu; the select stays on the bar.
  const visible = (toolbar.childNodes as Widget[]).filter((n) => !n.isHidden());
  expect(visible[0]).toBe(select);
  const more = toolbar.childNodes.at(-1) as Button;
  expect(widgetKernel(more).state.semantics.label).toBe("More");
  expect(more.isHidden()).toBe(false);
  const rows = await sourceRows(
    requiredFixtureValue(
      toolButtonMenuRow(more).items,
      "buttons overflow past non-overflowable controls requires toolButtonMenuRow(more).items",
    ),
  );
  expect(rows.map((row) => row.label)).toEqual(["a", "b"]);
  // Select + » still exceed 40px, so horizontal scroll fallback engages rather than clipping.
  expect(widgetKernel(toolbar).state.layout.overflowX).toBe("auto");

  // Widening clears the scroll fallback and brings buttons back.
  renderer.width = 200;
  renderer.emit({ type: "resize", id: toolbar.id, width: 200, height: 30 });
  expect(more.isHidden()).toBe(true);
  expect(widgetKernel(toolbar).state.layout.overflowX).toBeUndefined();
});

test("Segmented controls serialize into radio items in the » overflow menu", async () => {
  const renderer = new RowRenderer();
  const view = signal<"list" | "icons" | "columns">("list");
  const seg = new Segmented(
    [
      { value: "list", icon: "bulletlist", label: "List view" },
      { value: "icons", icon: "grid-2x2", label: "Icon view" },
      { value: "columns", icon: "view-columns", label: "Column view" },
    ],
    { variant: "icons" },
  )
    .bindValue(view)
    .onChange((v) => {
      view.set(v);
    });
  const field = new Select();
  const toolbar = new Toolbar().children([field, seg]);
  renderer.toolbar = toolbar;
  renderer.width = 50;
  widgetKernel(toolbar).mount(renderer, "root");
  renderer.emit({ type: "resize", id: toolbar.id, width: 50, height: 30 });
  const more = toolbar.childNodes.at(-1) as Button;
  expect(more.isHidden()).toBe(false);
  const rows = await sourceRows(
    requiredFixtureValue(
      toolButtonMenuRow(more).items,
      "Segmented overflow requires toolButtonMenuRow(more).items",
    ),
  );
  expect(rows.map((r) => ({ label: r.label, indicator: r.indicator, current: r.current }))).toEqual(
    [
      { label: "List view", indicator: "radio", current: true },
      { label: "Icon view", indicator: "radio", current: false },
      { label: "Column view", indicator: "radio", current: false },
    ],
  );
  await requiredProperty(
    requiredFixtureValue(rows[2], "Segmented overflow requires third row"),
    "action",
    "Segmented overflow requires action",
  ).action();
  expect(view.get()).toBe("columns");
});

test("a field after the last spacer stays pinned; the buttons before it overflow", async () => {
  const renderer = new RowRenderer();
  const field = new Select();
  const tool = (name: string) => new Button().look("tool").icon(name).tooltip(name);
  const [a, b, c] = ["a", "b", "c"].map(tool);
  const toolbar = new Toolbar().children([a, b, c, new Spacer(), field]);
  renderer.toolbar = toolbar;
  renderer.width = 100;
  widgetKernel(toolbar).mount(renderer, "root");
  renderer.emit({ type: "resize", id: toolbar.id, width: 100, height: 30 });
  // a b c end at 86 and the field at 118. Keeping the field (24 + a 4px gap)
  // and the » (24 + 4) inside the 6px inset leaves room up to 37: only a.
  const shown = (toolbar.childNodes as Widget[]).filter((n) => !n.isHidden());
  expect(shown.includes(field)).toBe(true);
  expect(shown.filter((n) => n === a || n === b || n === c)).toEqual([a]);
  const more = toolbar.childNodes.at(-1) as Button;
  expect(more.isHidden()).toBe(false);
  const rows = await sourceRows(
    requiredFixtureValue(
      toolButtonMenuRow(more).items,
      "a field after the last spacer stays pinned; the buttons before it overflow requires toolButtonMenuRow(more).items",
    ),
  );
  expect(rows.map((row) => row.label)).toEqual(["b", "c"]);
});

test("a shortcut hint follows the tooltip; the accessible name stays bare", () => {
  const start = new Button()
    .look("tool")
    .icon("play")
    .tooltip("Start")
    .ariaLabel("Start")
    .shortcut("F5");
  expect(widgetKernel(start).state.content.tooltip).toBe("Start (F5)");
  expect(widgetKernel(start).state.semantics.label).toBe("Start");
  start.tooltip("Continue");
  expect(widgetKernel(start).state.content.tooltip).toBe("Continue (F5)");
  start.shortcut(null);
  expect(widgetKernel(start).state.content.tooltip).toBe("Continue");
  expect(toolButtonMenuRow(start.shortcut("F5"))).toMatchObject({
    label: "Continue",
    iconName: "play",
    shortcut: "F5",
    disabled: false,
  });
});

test("a menu makes a tool button a popup button; its row is a submenu", async () => {
  const end = new Button()
    .look("tool")
    .icon("stop")
    .tooltip("End")
    .menu(new Menu().replaceItems([new Menu("End"), new Menu("Restart")]));
  expect(widgetKernel(end).state.semantics.hasPopup).toBe("menu");
  expect(widgetKernel(end).state.semantics.expanded).toBe(false);
  const row = toolButtonMenuRow(end);
  expect(row.action).toBeUndefined();
  const items = await sourceRows(
    requiredFixtureValue(
      row.items,
      "a menu makes a tool button a popup button; its row is a submenu requires row.items",
    ),
  );
  expect(items.map((item) => item.label)).toEqual(["End", "Restart"]);
  // A plain button is not one.
  expect(
    widgetKernel(new Button().look("tool").icon("play")).state.semantics.hasPopup,
  ).toBeUndefined();
});

test("a child resize that changes nothing the app shows does not reflow", () => {
  // The reflow's own moves resize children; those events bubble to the
  // toolbar. Reflowing on them again looped forever in a real browser.
  const s = setup(100);
  s.resize(100);
  const measures = () => s.renderer.measures;
  const before = measures();
  s.renderer.emit({ type: "resize", id: s.buttons[0].id, width: 0, height: 0 });
  s.renderer.emit({ type: "resize", id: s.toolbar.id, width: 100, height: 37 });
  expect(measures()).toBe(before);
  // The app showing a child does reflow.
  s.running.set(true);
  s.renderer.emit({ type: "resize", id: s.debug.id, width: 24, height: 22 });
  expect(measures()).toBeGreaterThan(before);
});

test("a toolbar's buttons keep the focus where it was when pressed", () => {
  const renderer = new RecordingRenderer();
  const tool = new Button().look("tool").icon("pause").tooltip("Pause");
  const form = new Button("OK");
  const bar = new Toolbar().child(tool);
  const mounted = widgetKernel(bar).mount(renderer, "desktop");
  const formMount = widgetKernel(form).mount(renderer, "desktop");
  const press = (id: number, operation: number) => ({
    type: "button-pointer" as const,
    id,
    operation,
    phase: "down" as const,
    inside: true,
    sample: {
      pointerId: 1,
      pointerType: "mouse" as const,
      primary: true,
      button: 0,
      buttons: 1,
      clientX: 1,
      clientY: 1,
      bounds: { left: 0, top: 0, right: 2, bottom: 2, width: 2, height: 2 },
      modifiers: { shift: false, alt: false, ctrl: false, meta: false },
    },
  });
  expect(widgetKernel(tool).state.control.pressFocus).toBe("keep");
  renderer.mounts[0].inputs.button(press(tool.id, 1));
  expect(renderer.focusRequests.map((r) => r.id)).not.toContain(tool.id);
  // An ordinary button still takes the focus when pressed.
  renderer.mounts[1].inputs.button(press(form.id, 2));
  expect(renderer.focusRequests.map((r) => r.id)).toContain(form.id);
  mounted.dispose();
  formMount.dispose();
});
