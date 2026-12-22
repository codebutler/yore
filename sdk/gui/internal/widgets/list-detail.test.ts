import { widgetKernel } from "../widget-kernel-access.ts";
import { expect, test } from "bun:test";
import { recordingEnvironment } from "../../test-environment.ts";
import { Box } from "./box.ts";
import { Button } from "./button.ts";
import { ListView } from "./list-view.ts";
import { Text } from "./text.ts";
import { ListDetail } from "./list-detail.ts";
import { Window } from "./window.ts";
import { Command } from "../../commands.ts";
import { signal } from "../../../std/signal.ts";
import { accentColor } from "./widget.ts";
import { colorPaint } from "../../canvas-surface.ts";

test("ListDetail defaults to a pixel-width, untinted detail pane", () => {
  const panes = new ListDetail(new Box(), new Box(), { defaultPx: 220 });
  // px mode sizes pane A rather than handing it a percentage basis.
  expect(widgetKernel(panes.paneA).state.layout.width).toEqual({ unit: "px", value: 220 });
  expect(widgetKernel(panes.paneB).state.paint.background).toBeUndefined();
});

test("ListDetail tints the detail pane only when asked", () => {
  const panes = new ListDetail(new Box(), new Box(), { detailBg: accentColor(0.04) });
  expect(widgetKernel(panes.paneB).state.paint.background).toEqual(colorPaint(accentColor(0.04)));
});

test("ListDetail still composes ratio splits and pane headers", () => {
  const listHeader = new Text().text("Events");
  const list = new Box();
  const panes = new ListDetail(list, new Box(), { mode: "ratio", defaultRatio: 0.35, listHeader });
  expect(widgetKernel(panes.paneA).state.layout.basis).toEqual({ unit: "percent", value: 35 });
  expect(panes.paneA.childNodes).toEqual([listHeader, list]);
});

test("ListDetail drills from list to detail with a Back bar on narrow viewports", () => {
  const host = recordingEnvironment(390, true);
  try {
    const list = new ListView<string>().rows([
      { id: "a", label: "Alpha" },
      { id: "b", label: "Beta" },
    ]);
    const detail = new Text("Detail");
    const md = new ListDetail(list, detail, { defaultPx: 200 });
    const mounted = widgetKernel(md).mount(host.renderer, "root", host.environment);

    host.renderer.emit({ type: "resize", id: md.id, width: 390, height: 700 });
    expect(md._isCompact()).toBe(true);
    expect(md._activeCompactPane()).toBe("list");
    expect(md.paneA.isHidden()).toBe(false);
    expect(md.paneB.isHidden()).toBe(true);

    // Selecting an item drills to the detail pane and reveals the Back button.
    md._showDetail();
    expect(md._activeCompactPane()).toBe("detail");
    expect(md.paneA.isHidden()).toBe(true);
    expect(md.paneB.isHidden()).toBe(false);

    const bar = md.childNodes[0] as Box;
    expect(bar.isHidden()).toBe(false);
    const back = bar.childNodes[0] as Button;
    back.activate();
    expect(md._activeCompactPane()).toBe("list");
    expect(md.paneA.isHidden()).toBe(false);
    expect(md.paneB.isHidden()).toBe(true);
    expect(bar.isHidden()).toBe(true);

    // Widening back restores desktop side-by-side layout.
    host.renderer.emit({ type: "resize", id: md.id, width: 720, height: 500 });
    expect(md._isCompact()).toBe(false);
    expect(md.paneA.isHidden()).toBe(false);
    expect(md.paneB.isHidden()).toBe(false);
    expect(md.divider.isHidden()).toBe(false);
    mounted.dispose();
  } finally {
    host.environment.dispose();
  }
});

test("nested phone drills show one back bar: the innermost goes back first", () => {
  const host = recordingEnvironment(390, true);
  try {
    const inner = new ListDetail(new Box(), new Text("Reader")).orientation("vertical");
    const outer = new ListDetail(new Box(), inner).backLabel("Folders").phonePane("second");
    const mounted = widgetKernel(outer).mount(host.renderer, "root", host.environment);
    host.renderer.emit({ type: "resize", id: outer.id, width: 390, height: 700 });
    host.renderer.emit({ type: "resize", id: inner.id, width: 390, height: 600 });
    const outerBar = outer.childNodes[0] as Box;
    const innerBar = inner.childNodes[0] as Box;

    // Starts on the second pane (the list), under the outer "Folders" bar.
    expect(outer.getPhonePane()).toBe("second");
    expect(outerBar.isHidden()).toBe(false);
    expect((outerBar.childNodes[0] as Button).getAriaLabel()).toBe("Folders");
    expect(innerBar.isHidden()).toBe(true);

    // Drilling into the reader hands the bar to the inner split.
    inner._showDetail();
    expect(outerBar.isHidden()).toBe(true);
    expect(innerBar.isHidden()).toBe(false);

    // Its Back returns to the list, and the outer bar comes back.
    (innerBar.childNodes[0] as Button).activate();
    expect(inner._activeCompactPane()).toBe("list");
    expect(innerBar.isHidden()).toBe(true);
    expect(outerBar.isHidden()).toBe(false);
    mounted.dispose();
  } finally {
    host.environment.dispose();
  }
});

test("a split's phone layout is a row: none leaves the phone layout", () => {
  const host = recordingEnvironment(390, true);
  try {
    const split = new ListDetail(new Box(), new Box());
    expect(split.getMobileBehavior()).toBe("drill");
    const mounted = widgetKernel(split).mount(host.renderer, "root", host.environment);
    host.renderer.emit({ type: "resize", id: split.id, width: 390, height: 700 });
    expect(split._isCompact()).toBe(true);
    split.mobileBehavior("none");
    expect(split._isCompact()).toBe(false);
    expect(split.paneA.isHidden()).toBe(false);
    expect(split.paneB.isHidden()).toBe(false);
    split.mobileBehavior("stack");
    expect(split._isCompact()).toBe(true);
    expect(split.getMobileBehavior()).toBe("stack");
    mounted.dispose();
  } finally {
    host.environment.dispose();
  }
});

test("a phone's reader bar carries the split's Phone Commands, following each command", () => {
  const host = recordingEnvironment(390, true);
  try {
    const reply = new Command("reply", "Reply").icon("undo");
    const remove = new Command("remove", "Delete").icon("delete").enabled(false);
    const md = new ListDetail(new Box(), new Text("Reader"))
      .orientation("vertical")
      .phoneCommands(["reply", "remove", "missing"]);
    const win = new Window({ frame: { name: "reader" } }).child(md);
    win.addCommand(reply);
    win.addCommand(remove);
    const mounted = host.environment.mount(win);
    host.renderer.emit({ type: "resize", id: md.id, width: 390, height: 700 });
    const bar = md.childNodes[0] as Box;
    const commands = bar.childNodes.find(
      (node): node is Box => node instanceof Box && !(node instanceof Button),
    );
    expect(md.getPhoneCommands()).toEqual(["reply", "remove", "missing"]);
    // On the list: no bar, no command buttons.
    expect(commands?.isHidden()).toBe(true);
    md._showDetail();
    expect(bar.isHidden()).toBe(false);
    const buttons = (commands?.childNodes ?? []) as Button[];
    expect(buttons.map((b) => b.getTooltip())).toEqual(["Reply", "Delete"]);
    expect(buttons[1]?.isEnabled()).toBe(false);
    remove.enabled(true);
    expect(buttons[1]?.isEnabled()).toBe(true);
    remove.visible(false);
    expect(buttons[1]?.isVisible()).toBe(false);
    mounted.dispose();
  } finally {
    host.environment.dispose();
  }
});

test("a bound phone pane moves the phone on each change, and the user moves it between", () => {
  const host = recordingEnvironment(390, true);
  try {
    const pane = signal<"first" | "second">("first");
    const md = new ListDetail(new Box(), new Text("Reader")).bindPhonePane(pane);
    const mounted = widgetKernel(md).mount(host.renderer, "root", host.environment);
    host.renderer.emit({ type: "resize", id: md.id, width: 390, height: 700 });
    expect(md._activeCompactPane()).toBe("list");
    pane.set("second");
    expect(md._activeCompactPane()).toBe("detail");
    // Back is the user's: the binding does not pull the phone back.
    ((md.childNodes[0] as Box).childNodes[0] as Button).activate();
    expect(md._activeCompactPane()).toBe("list");
    pane.set("first");
    pane.set("second");
    expect(md._activeCompactPane()).toBe("detail");
    mounted.dispose();
  } finally {
    host.environment.dispose();
  }
});
