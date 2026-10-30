// Flow layout at run time: Spacing/Justify reach the flow box, and a flowed
// child's Left/Top/Width/Height follow the rectangle the toolkit measured.

import { describe, expect, onTestFinished, spyOn, test } from "bun:test";
import { BUILTIN_CONTROLS } from "./controls/registry.ts";
import { RecordingRenderer } from "../../gui/widget-kernel.ts";
import { addControl, blankForm, setProp, setStateValue } from "./form-model.ts";
import { buildRunView } from "./run-view.ts";
import {
  Button,
  Color,
  ListDetail,
  SplitView,
  Style,
  TabbedPane,
  type Widget,
} from "../../gui/toolkit.ts";
import { colorThemeValue } from "../../platform/renderer/color-value.ts";

class LayoutRenderer extends RecordingRenderer {
  readonly rects = new Map<number, { left: number; top: number; width: number; height: number }>();
  override command(
    tree: Parameters<RecordingRenderer["command"]>[0],
    command: Parameters<RecordingRenderer["command"]>[1],
  ) {
    if (command.type === "measure" && this.rects.has(command.id)) {
      const r = this.rects.get(command.id)!;
      return {
        type: "rect" as const,
        rect: { ...r, right: r.left + r.width, bottom: r.top + r.height },
      };
    }
    return super.command(tree, command);
  }
}

function flowForm() {
  let doc = blankForm();
  doc = addControl(doc, "Box", {
    rect: { x: 10, y: 10, width: 200, height: 40 },
    id: "c_row",
  }).doc;
  doc = setProp(doc, "c_row", "flow", "row");
  doc = addControl(doc, "Button", {
    rect: { x: 0, y: 0, width: 40, height: 24 },
    id: "c_btn",
    parent: "c_row",
  }).doc;
  doc = addControl(doc, "Text", {
    rect: { x: 8, y: 80, width: 60, height: 16 },
    id: "c_lbl",
  }).doc;
  return doc;
}

describe("run view grid", () => {
  test("a grid child's stored Column Span reaches its widget; a bad one is one column", () => {
    let doc = flowForm();
    doc = setProp(doc, "c_row", "flow", "grid");
    doc = setProp(doc, "c_btn", "colSpan", 2);
    const view = buildRunView(BUILTIN_CONTROLS, doc);
    expect(view.form.childNodes[0]!.childNodes[0]!.state.layout.columnSpan).toBe(2);
    view.dispose();
    for (const bad of [0, 1.5, -2, "x"]) {
      const odd = buildRunView(BUILTIN_CONTROLS, setProp(doc, "c_btn", "colSpan", bad));
      expect(odd.form.childNodes[0]!.childNodes[0]!.state.layout.columnSpan ?? 1).toBe(1);
      odd.dispose();
    }
    // Not in a grid: ignored.
    const column = buildRunView(BUILTIN_CONTROLS, setProp(doc, "c_row", "flow", "column"));
    expect(column.form.childNodes[0]!.childNodes[0]!.state.layout.columnSpan).toBeUndefined();
    column.dispose();
  });
});

describe("run view grid rows", () => {
  const rows = (doc: ReturnType<typeof flowForm>) => {
    const view = buildRunView(BUILTIN_CONTROLS, doc);
    const tracks = view.form.childNodes[0]!.state.layout.rowTracks;
    view.dispose();
    return tracks;
  };
  test("a grid Box's stored Row Sizes lay out its rows", () => {
    let doc = flowForm();
    doc = setProp(doc, "c_row", "flow", "grid");
    expect(rows(doc)).toBeUndefined();
    doc = setProp(doc, "c_row", "gridRowSizes", "1 1");
    expect(rows(doc)).toEqual([
      { unit: "fraction", value: 1 },
      { unit: "fraction", value: 1 },
    ]);
    // Not in a grid: ignored.
    expect(rows(setProp(doc, "c_row", "flow", "column"))).toBeUndefined();
  });
  test("a stored Row Sizes the Box refuses leaves automatic rows; the form still builds", () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    onTestFinished(() => warn.mockRestore());
    let doc = flowForm();
    doc = setProp(doc, "c_row", "flow", "grid");
    for (const bad of ["abc", "1 x", "0", "-1"])
      expect(rows(setProp(doc, "c_row", "gridRowSizes", bad))).toBeUndefined();
    // The rest of the Box and its children are still there.
    const view = buildRunView(BUILTIN_CONTROLS, setProp(doc, "c_row", "gridRowSizes", "abc"));
    expect(view.form.childNodes[0]!.childNodes.length).toBeGreaterThan(0);
    view.dispose();
  });
});

describe("run view flow", () => {
  test("spacing and justify update the flow box, and a child takes its measured rectangle", () => {
    const view = buildRunView(BUILTIN_CONTROLS, flowForm());
    const renderer = new LayoutRenderer();
    const content = view.form.parent!.parent!;
    const mounted = content.mount(renderer, "test");
    // A Row is the flow box its controls go in.
    const rowHost = view.form.childNodes[0]!;
    const layer = rowHost;
    const buttonHost = layer.childNodes[0]!;
    expect(layer.state.layout.gap).toBe(0);
    expect(layer.state.layout.justify).toBe("start");

    const row = view.controls.get("c_row")!;
    row.instance.set("gap", 20);
    row.instance.set("justify", "end");
    row.instance.set("items", "center");
    view.setFlow("c_row");
    expect(layer.state.layout.gap).toBe(20);
    expect(layer.state.layout.justify).toBe("end");
    expect(layer.state.layout.align).toBe("center");
    // Fixed on both axes until code says otherwise.
    expect(buttonHost.state.layout.width).toEqual({ unit: "px", value: 40 });
    const button = view.controls.get("c_btn")!;
    button.instance.set("heightSizing", "fill");
    button.instance.set("widthSizing", "fill");
    view.setSizing("c_btn");
    expect(buttonHost.state.layout.alignSelf).toBe("stretch");
    expect(buttonHost.state.layout.grow).toBe(1);
    button.instance.set("widthSizing", "hug");
    view.setSizing("c_btn");
    expect(buttonHost.state.layout.grow).toBe(0);
    expect(buttonHost.state.layout.width).toEqual({ unit: "auto" });

    renderer.rects.set(buttonHost.id, { left: 30, top: 16, width: 80, height: 24 });
    renderer.rects.set(rowHost.id, { left: 10, top: 10, width: 200, height: 40 });
    view.syncFlow("c_btn");
    expect(view.controls.get("c_btn")!.rect).toEqual({ x: 20, y: 6, width: 80, height: 24 });
    // An absolute control is not rewritten from a measurement.
    expect(view.controls.get("c_lbl")!.rect).toEqual({ x: 8, y: 80, width: 60, height: 16 });
    mounted.dispose();
  });

  test("a resize of the form adopts the laid-out rectangles before Form_Resize", () => {
    const view = buildRunView(BUILTIN_CONTROLS, flowForm());
    const renderer = new LayoutRenderer();
    const content = view.form.parent!.parent!;
    const mounted = content.mount(renderer, "test");
    const rowHost = view.form.childNodes[0]!;
    const buttonHost = rowHost.childNodes[0]!;
    renderer.rects.set(buttonHost.id, { left: 16, top: 14, width: 120, height: 28 });
    renderer.rects.set(rowHost.id, { left: 0, top: 0, width: 200, height: 40 });
    const seen: string[] = [];
    view.onFormResize(() => {
      seen.push(`${view.controls.get("c_btn")!.rect.width}`);
    });
    renderer.emit({ type: "resize", id: content.id, width: 500, height: 400 });
    expect(seen).toEqual(["120"]);
    expect(view.controls.get("c_btn")!.rect).toEqual({ x: 16, y: 14, width: 120, height: 28 });
    mounted.dispose();
  });
});

describe("run view placement", () => {
  test("a form background click carries the toolkit's Shift, button and activation", async () => {
    const view = buildRunView(BUILTIN_CONTROLS, blankForm());
    const renderer = new RecordingRenderer();
    const mounted = view.form.parent!.parent!.mount(renderer, "test");
    const heard: unknown[] = [];
    view.onInput((id, input) => {
      if (id === "" && input.type === "click") heard.push(input.sample);
    });
    renderer.emit({
      type: "press",
      id: view.form.id,
      button: 2,
      clientX: 42,
      clientY: 26,
      clickCount: 1,
      activatedWindow: true,
      bounds: { left: 0, top: 0, right: 400, bottom: 300, width: 400, height: 300 },
      modifiers: { shift: true, ctrl: false, alt: false, meta: false },
    });
    expect(heard).toMatchObject([{ shift: true, button: 2, activatedWindow: true }]);
    const { bindHost } = await import("../bindings/dispatch.ts");
    const { GENERATED_BINDINGS } = await import("../generated/host.ts");
    const { wrapForm } = await import("../generated/gui/form/host.ts");
    const { Form } = await import("../../gui/form.ts");
    const bindings = bindHost(GENERATED_BINDINGS);
    try {
      const [fields] = bindings.eventWire(wrapForm.wrap(new Form()), "Click", { e: heard[0] });
      expect(fields).toMatchObject({ shift: true, button: 2, activatedWindow: true });
    } finally {
      bindings.dispose();
    }
    mounted.dispose();
    view.dispose();
  });
  test("each control is its own widget, placed on the form at its rectangle", () => {
    const view = buildRunView(BUILTIN_CONTROLS, flowForm());
    const label = view.controls.get("c_lbl")!;
    expect(label.instance.widget.parent).toBe(view.form);
    expect(label.instance.widget.getLeft()).toBe(8);
    expect(label.instance.widget.getTop()).toBe(80);
    expect(label.instance.widget.getWidth()).toBe(60);
    // A Row's controls flow in the Row itself.
    const row = view.controls.get("c_row")!;
    const button = view.controls.get("c_btn")!;
    expect(button.instance.widget.parent).toBe(row.instance.widget);
  });

  test("a control's resize does not resize the form (resize bubbles)", () => {
    const view = buildRunView(BUILTIN_CONTROLS, flowForm());
    const renderer = new LayoutRenderer();
    const content = view.form.parent!.parent!;
    const mounted = content.mount(renderer, "test");
    const resized: string[] = [];
    view.onFormResize((w, h) => resized.push(`${w}x${h}`));
    const label = view.controls.get("c_lbl")!;
    renderer.emit({ type: "resize", id: label.instance.widget.id, width: 60, height: 16 });
    expect(resized).toEqual([]);
    expect(view.form.state.layout.width).toEqual({ unit: "px", value: flowForm().form.width });
    renderer.emit({ type: "resize", id: content.id, width: 500, height: 300 });
    expect(resized).toEqual(["500x300"]);
    mounted.dispose();
  });
});

describe("run view slots and own flow", () => {
  function slotForm() {
    let doc = blankForm();
    doc = addControl(doc, "SplitView", {
      rect: { x: 0, y: 0, width: 300, height: 200 },
      id: "c_split",
    }).doc;
    doc = addControl(doc, "Button", {
      rect: { x: 4, y: 4, width: 60, height: 24 },
      id: "c_a",
      parent: "c_split",
    }).doc;
    doc = addControl(doc, "Text", {
      rect: { x: 8, y: 8, width: 60, height: 16 },
      id: "c_b",
      parent: "c_split",
      slot: "b",
    }).doc;
    doc = addControl(doc, "Toolbar", {
      rect: { x: 0, y: 200, width: 300, height: 30 },
      id: "c_bar",
    }).doc;
    doc = addControl(doc, "Button", {
      rect: { x: 0, y: 0, width: 24, height: 22 },
      id: "c_tool",
      parent: "c_bar",
    }).doc;
    return doc;
  }

  test("a control goes in its slot's container; the first slot by default", () => {
    const doc = slotForm();
    expect(doc.controls.find((c) => c.id === "c_a")!.slot).toBe("a");
    const view = buildRunView(BUILTIN_CONTROLS, doc);
    const split = view.controls.get("c_split")!.instance;
    expect(view.controls.get("c_a")!.instance.widget.parent).toBe(split.slot!("a"));
    expect(view.controls.get("c_b")!.instance.widget.parent).toBe(split.slot!("b"));
    expect(split.slot!("a")!.parent).toBe(split.widget);
  });

  test("a Toolbar's controls flow in the Toolbar, which keeps its own layout", () => {
    const view = buildRunView(BUILTIN_CONTROLS, slotForm());
    const bar = view.controls.get("c_bar")!.instance.widget;
    expect(view.controls.get("c_tool")!.instance.widget.parent).toBe(bar);
    expect(view.controls.get("c_tool")!.instance.widget.state.layout.position).toBe("relative");
    // No Row/Column gap or padding written over the Toolbar's own.
    expect(bar.state.layout.gap).toBeUndefined();
  });

  test("a control in a slot anchors to the slot's size as its layout reports it", () => {
    let doc = slotForm();
    doc = {
      ...doc,
      controls: doc.controls.map((c) =>
        c.id === "c_b" ? { ...c, props: { ...c.props, anchor: "top right" } } : c,
      ),
    };
    const view = buildRunView(BUILTIN_CONTROLS, doc);
    const renderer = new LayoutRenderer();
    const content = view.form.parent!.parent!;
    const mounted = content.mount(renderer, "test");
    const pane = view.controls.get("c_split")!.instance.slot!("b")!;
    renderer.emit({ type: "resize", id: pane.id, width: 150, height: 200 });
    renderer.emit({ type: "resize", id: pane.id, width: 200, height: 200 });
    expect(view.controls.get("c_b")!.rect.x).toBe(58);
    mounted.dispose();
  });
});

describe("run view keyed slots (TabbedPane pages)", () => {
  test("a keyed panel and fixed center stay in separate DockLayout slots", () => {
    let doc = blankForm();
    doc = addControl(doc, "DockLayout", {
      rect: { x: 0, y: 0, width: 300, height: 200 },
      id: "c_dock",
    }).doc;
    doc = {
      ...doc,
      controls: doc.controls.map((c) =>
        c.id === "c_dock"
          ? { ...c, props: { ...c.props, flow: "column", panelNames: "Desktops" } }
          : c,
      ),
    };
    doc = addControl(doc, "ListView", {
      rect: { x: 0, y: 0, width: 100, height: 200 },
      id: "c_hosts",
      parent: "c_dock",
      slot: "Desktops",
    }).doc;
    doc = addControl(doc, "DocumentLayout", {
      rect: { x: 0, y: 0, width: 200, height: 200 },
      id: "c_documents",
      parent: "c_dock",
      slot: "center",
    }).doc;
    const view = buildRunView(BUILTIN_CONTROLS, doc);
    const dock = view.controls.get("c_dock")!.instance;
    expect(view.controls.get("c_hosts")!.instance.widget.parent).toBe(dock.slot!("Desktops"));
    expect(view.controls.get("c_documents")!.instance.widget.parent).toBe(dock.slot!("center"));
    expect(dock.slot!("center")).not.toBe(dock.slot!("Desktops"));
    expect(view.controls.get("c_hosts")!.instance.widget.state.layout.position).toBe("absolute");
    expect(view.controls.get("c_documents")!.instance.widget.state.layout.position).toBe(
      "absolute",
    );
  });

  test("a control goes in the page of its tab; an unknown tab is the first", () => {
    let doc = blankForm();
    doc = addControl(doc, "TabbedPane", {
      rect: { x: 0, y: 0, width: 300, height: 200 },
      id: "c_tabs",
    }).doc;
    doc = {
      ...doc,
      controls: doc.controls.map((c) =>
        c.id === "c_tabs" ? { ...c, props: { ...c.props, tabLabels: "One\nTwo" } } : c,
      ),
    };
    doc = addControl(doc, "Button", {
      rect: { x: 4, y: 4, width: 60, height: 24 },
      id: "c_two",
      parent: "c_tabs",
      slot: "Two",
    }).doc;
    doc = addControl(doc, "Button", {
      rect: { x: 4, y: 4, width: 60, height: 24 },
      id: "c_one",
      parent: "c_tabs",
      slot: "Gone",
    }).doc;
    expect(doc.controls.find((c) => c.id === "c_one")!.slot).toBe("One");
    const view = buildRunView(BUILTIN_CONTROLS, doc);
    const tabs = view.controls.get("c_tabs")!.instance;
    const two = tabs.slot!("Two")!;
    expect(view.controls.get("c_two")!.instance.widget.parent).toBe(two);
    expect(view.controls.get("c_one")!.instance.widget.parent).toBe(tabs.slot!("One"));
    // Only the selected tab's page shows.
    expect(two.isVisible()).toBe(false);
    expect(tabs.slot!("One")!.isVisible()).toBe(true);
  });
});

describe("run view: containers built in code", () => {
  test("a SplitView or ListDetail made in code takes controls in its panes; a TabbedPane in its pages", () => {
    const view = buildRunView(BUILTIN_CONTROLS, blankForm());
    const spec = (id: string, type: string) => ({
      id,
      type,
      name: "",
      x: 0,
      y: 0,
      width: 100,
      height: 60,
      tabIndex: 0,
      props: {},
    });
    const made = (id: string, type: string, widget: Widget) => ({
      spec: spec(id, type),
      instance: BUILTIN_CONTROLS.type(type).adopt(widget),
      rect: { x: 0, y: 0, width: 100, height: 60 },
    });
    const split = new SplitView();
    view.addControl(made("s", "SplitView", split), null);
    const first = new Button("first");
    const second = new Button("second");
    view.addControl(made("b1", "Button", first), "s");
    view.addControl(made("b2", "Button", second), "s", "b");
    expect(first.parent).toBe(split.paneA);
    expect(second.parent).toBe(split.paneB);

    const md = new ListDetail();
    view.addControl(made("m", "ListDetail", md), null);
    const inDetail = new Button("detail");
    view.addControl(made("b4", "Button", inDetail), "m", "detail");
    expect(inDetail.parent).toBe(md.detail);

    const tabs = new TabbedPane([
      { value: "One", label: "One" },
      { value: "Two", label: "Two" },
    ]);
    view.addControl(made("t", "TabbedPane", tabs), null);
    const third = new Button("third");
    view.addControl(made("b3", "Button", third), "t", "Two");
    expect(third.parent?.parent).toBe(tabs.panes);
    expect(third.parent?.isVisible()).toBe(false);
  });
});

describe("run view state looks", () => {
  const accent = (opacity: number) => colorThemeValue(Color.parse(`accent@${opacity}`)!);

  function selectedForm() {
    return setStateValue(flowForm(), "c_btn", "selected", "background", "accent@0.28");
  }

  test("a control's Selected look is its widget's selected style", () => {
    const view = buildRunView(BUILTIN_CONTROLS, selectedForm());
    const button = view.controls.get("c_btn")!.instance.widget;
    expect(button.state.paint.states?.selected?.background).toEqual(accent(0.28));
    // Another control, and a state not designed, are untouched.
    expect(
      view.controls.get("c_lbl")!.instance.widget.state.paint.states?.selected,
    ).toBeUndefined();
    expect(button.state.paint.states?.hover).toBeUndefined();
    view.dispose();
  });

  test("a selectedStyle from code merges over the designed look", () => {
    const view = buildRunView(BUILTIN_CONTROLS, selectedForm());
    const button = view.controls.get("c_btn")!.instance.widget;
    button.selectedStyle(new Style().foreground(Color.parse("#112233")!));
    const selected = button.state.paint.states?.selected;
    expect(selected?.background).toEqual(accent(0.28));
    expect(selected?.foreground).toEqual(colorThemeValue(Color.parse("#112233")!));
    view.dispose();
  });

  test("a form with no looks builds with no state styles of its own", () => {
    const view = buildRunView(BUILTIN_CONTROLS, flowForm());
    expect(view.controls.get("c_lbl")!.instance.widget.state.paint.states).toBeUndefined();
    view.dispose();
  });
});
