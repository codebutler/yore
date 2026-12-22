import { widgetKernel } from "../../gui/internal/widget-kernel-access.ts";
import { required as requireFixture } from "../../std/testing/required.ts";
// What run-view.test.ts held before a form's Wren built its own controls
// (control-source.ts), now on the real VM through the headless program
// host: a grid's Column Span and Row Sizes (and a refused one), slots and
// the first slot by default, a Toolbar's own flow, TabbedPane pages and
// DockLayout panels, containers made in code, and state looks.

import { afterAll, beforeAll, describe, expect, onTestFinished, spyOn, test } from "bun:test";
import {
  addControl,
  blankForm,
  setCode,
  setProp,
  setStateValue,
  type WindowDoc,
} from "./form-model.ts";
import { blankProject, parseProject, replaceForm, serializeProject } from "./project-model.ts";
import type { PropValue } from "./controls/types.ts";
import { startTestRun } from "./test-run.ts";
import { wireByName } from "./test-wiring.ts";
import {
  Color,
  type ListDetail,
  type SplitView,
  type TabbedPane,
  Widget,
} from "../../gui/toolkit.ts";
import { colorThemeValue } from "../../platform/renderer/color-value.ts";
import { bindTestStorage } from "../../platform/storage-test-fixture.ts";

// App state reads need storage; a test realm binds none of its own.
let releaseStorage = () => {};
beforeAll(() => {
  releaseStorage = bindTestStorage(new Map());
});
afterAll(() => {
  releaseStorage();
});

const FORM1 = `import "gui/toolkit" for Window
class Window1 is Window {
}
`;

function run(doc: WindowDoc, code = FORM1) {
  return startTestRun(wireByName(replaceForm(blankProject(), "f_1", setCode(doc, code))));
}

type Run = Awaited<ReturnType<typeof run>>;

async function using(doc: WindowDoc, body: (sample: Run) => void | Promise<void>, code = FORM1) {
  const sample = await run(doc, code);
  try {
    expect(sample.vm.errors()).toEqual([]);
    await body(sample);
  } finally {
    await sample.vm.dispose();
  }
}

/** A Row Box holding a Button, and a Text beside it. */
function flowForm(): WindowDoc {
  let doc = blankForm();
  doc = addControl(doc, "Box", { rect: { x: 10, y: 10, width: 200, height: 40 }, id: "c_row" }).doc;
  doc = setProp(doc, "c_row", "flow", "row");
  doc = addControl(doc, "Button", {
    rect: { x: 0, y: 0, width: 40, height: 24 },
    id: "c_btn",
    parent: "c_row",
  }).doc;
  doc = addControl(doc, "Text", { rect: { x: 8, y: 80, width: 60, height: 16 }, id: "c_lbl" }).doc;
  return doc;
}

describe("a grid Box", () => {
  test("a child's stored Column Span reaches its widget; a bad one is one column", async () => {
    let doc = setProp(flowForm(), "c_row", "flow", "grid");
    await using(setProp(doc, "c_btn", "colSpan", 2), (s) => {
      expect(widgetKernel(s.widget("c_btn")).state.layout.columnSpan).toBe(2);
    });
    for (const bad of [0, 1.5, -2, "x"])
      await using(setProp(doc, "c_btn", "colSpan", bad), (s) => {
        expect(widgetKernel(s.widget("c_btn")).state.layout.columnSpan ?? 1).toBe(1);
      });
    // Not in a grid: ignored.
    doc = setProp(setProp(doc, "c_btn", "colSpan", 2), "c_row", "flow", "column");
    await using(doc, (s) => {
      expect(widgetKernel(s.widget("c_btn")).state.layout.columnSpan).toBeUndefined();
    });
  });

  test("its stored Row Sizes lay out its rows", async () => {
    const doc = setProp(flowForm(), "c_row", "flow", "grid");
    await using(doc, (s) => {
      expect(widgetKernel(s.widget("c_row")).state.layout.rowTracks).toBeUndefined();
    });
    await using(setProp(doc, "c_row", "gridRowSizes", "1 1"), (s) => {
      expect(widgetKernel(s.widget("c_row")).state.layout.rowTracks).toEqual([
        { unit: "fraction", value: 1 },
        { unit: "fraction", value: 1 },
      ]);
    });
  });

  test("a stored Row Sizes the Box refuses leaves automatic rows; the form still builds", async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    onTestFinished(() => {
      warn.mockRestore();
    });
    const doc = setProp(flowForm(), "c_row", "flow", "grid");
    for (const bad of ["abc", "1 x", "0", "-1", "1fr"])
      await using(setProp(doc, "c_row", "gridRowSizes", bad), (s) => {
        expect(widgetKernel(s.widget("c_row")).state.layout.rowTracks).toBeUndefined();
        // The rest of the Box, its children and the form are all there.
        expect(widgetKernel(s.widget("c_row")).state.layout.columns).toBeDefined();
        expect(s.widget("c_btn").parent).toBe(s.widget("c_row"));
        expect(s.get("c_lbl", "left")).toBe(8);
      });
  });
});

/** A SplitView with a Button in its first slot (by default) and a Text in
 *  its second, and a Toolbar with a Button. */
function slotForm(): WindowDoc {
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

describe("slots and own flow", () => {
  test("a control goes in its slot's box; the first slot by default", async () => {
    const doc = slotForm();
    expect(
      requireFixture(
        doc.controls.find((c) => c.id === "c_a"),
        'emitted-layout.test.ts:141: expected doc.controls.find((c) => c.id === "c_a")',
      ).slot,
    ).toBe("a");
    // A slot the file names that the SplitView does not have is its first.
    const odd = {
      ...doc,
      controls: doc.controls.map((c) => (c.id === "c_b" ? { ...c, slot: "nowhere" } : c)),
    };
    await using(doc, (s) => {
      const split = s.widget("c_split") as SplitView;
      expect(s.widget("c_a").parent).toBe(split.paneA);
      expect(s.widget("c_b").parent).toBe(split.paneB);
      expect(split.paneA.parent).toBe(split);
    });
    await using(odd, (s) => {
      expect(s.widget("c_b").parent).toBe((s.widget("c_split") as SplitView).paneA);
    });
  });

  test("a Toolbar's controls flow in the Toolbar, which keeps its own layout", async () => {
    await using(slotForm(), (s) => {
      const bar = s.widget("c_bar");
      expect(s.widget("c_tool").parent).toBe(bar);
      expect(widgetKernel(s.widget("c_tool")).state.layout.position).toBe("relative");
      // No Row/Column gap or padding written over the Toolbar's own.
      expect(widgetKernel(bar).state.layout.gap).toBeUndefined();
    });
  });
});

describe("keyed slots", () => {
  test("a control goes in the page of its tab; an unknown tab is the first", async () => {
    let doc = blankForm();
    doc = addControl(doc, "TabbedPane", {
      rect: { x: 0, y: 0, width: 300, height: 200 },
      id: "c_tabs",
    }).doc;
    doc = setProp(doc, "c_tabs", "tabLabels", "One\nTwo");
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
    expect(
      requireFixture(
        doc.controls.find((c) => c.id === "c_one"),
        'emitted-layout.test.ts:189: expected doc.controls.find((c) => c.id === "c_one")',
      ).slot,
    ).toBe("One");
    // A file that still names a tab the pane no longer has.
    doc = {
      ...doc,
      controls: doc.controls.map((c) => (c.id === "c_one" ? { ...c, slot: "Gone" } : c)),
    };
    await using(doc, (s) => {
      const tabs = s.widget("c_tabs") as TabbedPane;
      const two = s.widget("c_two").parent as Widget;
      const one = s.widget("c_one").parent as Widget;
      expect(two).not.toBe(one);
      expect(two.parent).toBe(tabs.panes);
      expect(one.parent).toBe(tabs.panes);
      // Only the selected (first) tab's page shows.
      expect(one.isVisible()).toBe(true);
      expect(two.isVisible()).toBe(false);
    });
  });

  test("a keyed panel and the fixed center stay in separate DockLayout slots", async () => {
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
    await using(doc, (s) => {
      const hosts = s.widget("c_hosts");
      const documents = s.widget("c_documents");
      expect(hosts.parent).toBeDefined();
      expect(documents.parent).toBeDefined();
      expect(hosts.parent).not.toBe(documents.parent);
      expect(widgetKernel(hosts).state.layout.position).toBe("absolute");
      expect(widgetKernel(documents).state.layout.position).toBe("absolute");
    });
  });
});

describe("containers made in code", () => {
  test("a SplitView or ListDetail takes controls in its panes, a TabbedPane in its pages", async () => {
    const code = `import "gui/toolkit" for Button, Window
import "gui/layout" for SplitView, ListDetail, TabbedPane
class Window1 is Window {
  Window_Load() {
    var split = SplitView.new()
    this.add(split)
    this.add(Button.new("first"), split)
    this.add(Button.new("second"), split, "b")
    this.add(Button.new("stray"), split, "nowhere")
    var md = ListDetail.new()
    this.add(md)
    this.add(Button.new("detail"), md, "detail")
    var tabs = TabbedPane.new([{"value": "One", "label": "One"}, {"value": "Two", "label": "Two"}])
    this.add(tabs)
    this.add(Button.new("third"), tabs, "Two")
  }
}
`;
    await using(
      blankForm(),
      (s) => {
        const made = s.controls("Window1").filter((id) => id.startsWith("rt_"));
        const [split, first, second, stray, md, detail, tabs, third] = made.map((id) =>
          s.widget(id),
        );
        expect(made).toHaveLength(8);
        expect(requireFixture(first, "emitted-layout.test.ts:274: expected first").parent).toBe(
          (split as SplitView).paneA,
        );
        expect(requireFixture(second, "emitted-layout.test.ts:275: expected second").parent).toBe(
          (split as SplitView).paneB,
        );
        expect(requireFixture(stray, "emitted-layout.test.ts:276: expected stray").parent).toBe(
          (split as SplitView).paneA,
        );
        expect(requireFixture(detail, "emitted-layout.test.ts:277: expected detail").parent).toBe(
          (md as ListDetail).detail,
        );
        expect(
          requireFixture(third, "emitted-layout.test.ts:278: expected third").parent?.parent,
        ).toBe((tabs as TabbedPane).panes);
        const page = requireFixture(third, "Third tab control must exist").parent;
        if (!(page instanceof Widget)) throw new Error("Tab page must be a Widget");
        expect(page.isVisible()).toBe(false);
      },
      code,
    );
  });
});

describe("the form's box", () => {
  test("fills its window from its designed height, so a printed form is not nothing", async () => {
    await using(flowForm(), (s) => {
      // The box the form's Wren built (formBox is its window's stand-in).
      const layout = widgetKernel(s.formBox("Window1").childNodes[0] as Widget).state.layout;
      // It grows into the window's body and may shrink below its height
      // (a smaller window) ...
      expect([layout.grow, layout.shrink, layout.minHeight]).toEqual([
        1,
        1,
        { unit: "px", value: 0 },
      ]);
      // ... from its designed height, which is all it has when its window is
      // as tall as its content (printed): a box that only filled had none.
      expect(layout.basis).toEqual({ unit: "auto" });
      expect(layout.height).toEqual({ unit: "px", value: flowForm().form.height });
      expect(layout.alignSelf).toBe("stretch");
    });
  });
});

describe("state looks", () => {
  const accent = (opacity: number) =>
    colorThemeValue(
      requireFixture(
        Color.parse(`accent@${String(opacity)}`),
        "emitted-layout.test.ts:308: expected Color.parse(`accent@${String(opacity)}`)",
      ),
    );
  const selectedForm = () =>
    setStateValue(flowForm(), "c_btn", "selected", "background", "accent@0.28");

  test("a control's Selected look is its widget's selected style", async () => {
    await using(selectedForm(), (s) => {
      const button = s.widget("c_btn");
      expect(widgetKernel(button).state.paint.states?.selected?.background).toEqual(accent(0.28));
      // Another control, and a state not designed, are untouched.
      expect(widgetKernel(s.widget("c_lbl")).state.paint.states?.selected).toBeUndefined();
      expect(widgetKernel(button).state.paint.states?.hover).toBeUndefined();
    });
  });

  test("a designed outline runs as a one-pixel outline in its Outline Style", async () => {
    let doc = setStateValue(flowForm(), "c_btn", "selected", "outline", "accent@0.6");
    doc = setStateValue(doc, "c_btn", "selected", "outlineStyle", "dashed");
    await using(doc, (s) => {
      expect(s.widget("c_btn").state.paint.states?.selected?.outline).toEqual({
        width: 1,
        offset: 0,
        pattern: "dashed",
        color: accent(0.6),
      });
    });
  });

  test("a selectedStyle from code merges over the designed look", async () => {
    const code = `import "gui/toolkit" for Style, Window
import "std/color" for Color
class Window1 is Window {
  Window_Load() {
    button1.selectedStyle(Style.new().foreground(Color.parse("#112233")))
  }
}
`;
    let doc = selectedForm();
    doc = {
      ...doc,
      controls: doc.controls.map((c) => (c.id === "c_btn" ? { ...c, name: "button1" } : c)),
    };
    await using(
      doc,
      (s) => {
        const selected = widgetKernel(s.widget("c_btn")).state.paint.states?.selected;
        expect(selected?.background).toEqual(accent(0.28));
        expect(selected?.foreground).toEqual(
          colorThemeValue(
            requireFixture(
              Color.parse("#112233"),
              'emitted-layout.test.ts:342: expected Color.parse("#112233")',
            ),
          ),
        );
      },
      code,
    );
  });

  test("a form with no looks builds with no state styles of its own", async () => {
    await using(flowForm(), (s) => {
      expect(widgetKernel(s.widget("c_lbl")).state.paint.states).toBeUndefined();
    });
  });
});

describe("a stored value the control refuses", () => {
  // What a hand-edited file or an older save may hold: a value of the wrong
  // type for its row (or a list index past the list). The control keeps its
  // own value, a warning names the row, and the form still builds — as
  // the prerequisite branch's TypeScript build did. (A refusal is warned
  // once per type, row and value, so each case's value is its own.)
  const CASES: readonly (readonly [
    string,
    string,
    string,
    PropValue,
    Record<string, PropValue>?,
  ])[] = [
    ["Checkbox", "c_chk", "checked", "yes"],
    ["Button", "c_btn", "enabled", "no"],
    ["Slider", "c_sld", "value", "abc"],
    ["Slider", "c_max", "max", "x"],
    ["ListView", "c_lst", "selectedIndex", 7],
    ["Select", "c_sel", "selectedIndex", 9],
    ["Box", "c_box", "gridRowSizes", "2fr", { flow: "grid" }],
  ];

  test.each(CASES)(
    "%s (%s): %s = %p leaves the control at its own value",
    async (type, id, key, bad, more) => {
      const warn = spyOn(console, "warn").mockImplementation(() => {});
      onTestFinished(() => {
        warn.mockRestore();
      });
      let doc = addControl(blankForm(), type, { rect: { x: 10, y: 10 }, id }).doc;
      doc = addControl(doc, "Text", { rect: { x: 10, y: 200 }, id: "c_after" }).doc;
      doc = setProp(doc, "c_after", "text", "still built");
      doc = {
        ...doc,
        controls: doc.controls.map((c) =>
          c.id === id ? { ...c, props: { ...c.props, ...more, [key]: bad } } : c,
        ),
      };
      // As a file holds it: through the project's own parse.
      const p = parseProject(
        serializeProject(replaceForm(blankProject(), "f_1", setCode(doc, FORM1))),
      );
      expect(
        requireFixture(
          p.forms[0].doc.controls.find((c) => c.id === id),
          "emitted-layout.test.ts:388: expected p.forms[0].doc.controls.find((c) => c.id === id)",
        ).props[key],
      ).toEqual(bad);
      const sample = await startTestRun(p);
      try {
        expect(sample.vm.errors()).toEqual([]);
        expect(sample.get("c_after", "text")).toBe("still built");
        expect(sample.get(id, key)).not.toEqual(bad);
        expect(warn.mock.calls.map((c) => String(c[0])).join("\n")).toContain(
          `${key} = ${JSON.stringify(bad)} refused`,
        );
      } finally {
        await sample.vm.dispose();
      }
    },
  );
});
