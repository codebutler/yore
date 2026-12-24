import { required as requireFixture } from "../../std/testing/required.ts";
import { Color } from "../../std/color.ts";
import { FRAME_PAPER, FRAME_TITLEBAR } from "./frame-defaults.ts";
import { calculatedLength, percent, px } from "../../gui/internal/widgets/widget.ts";
import { expect, test } from "bun:test";
import { Box } from "../../gui/internal/widgets/box.ts";
import { EmptyState } from "../../gui/internal/widgets/empty-state.ts";
import { Button, setButtonRecipe } from "../../gui/internal/widgets/button.ts";
import { Text } from "../../gui/internal/widgets/text.ts";
import { Link } from "../../gui/internal/widgets/link.ts";
import { Image } from "../../gui/internal/widgets/image.ts";
import { Icon } from "../../gui/internal/widgets/icon.ts";
import { Input } from "../../gui/internal/widgets/input.ts";
import { Slider } from "../../gui/internal/widgets/slider.ts";
import { TextArea } from "../../gui/internal/widgets/text-area.ts";
import { Window } from "../../gui/internal/widgets/window.ts";
import { WindowBody } from "../../gui/internal/widgets/window-body.ts";
import { TabbedPane } from "../../gui/internal/widgets/tabbed-pane.ts";
import { CodeEditor } from "../../gui/internal/widgets/code-editor.ts";
import { RetainedScene } from "./retained-scene.ts";
import { SceneLayout, type SceneLayoutEnvironment } from "./scene-layout.ts";
import { EngineLayoutBox } from "./yoga-layout-core.ts";
import { layoutVerifyShadowing } from "./skia-layout-verify.ts";
import { FRAME_INACTIVE_OPACITY } from "./frame-defaults.ts";
import { SLIDER_DEFAULTS } from "./slider-defaults.ts";
import { windowFrameNode as frameOf } from "../../gui/internal/window-frame/frame-node.ts";
import { windowSystem } from "../../gui/internal/widgets/window.ts";

const environment: SceneLayoutEnvironment = {
  metrics: {
    viewportWidth: 320,
    viewportHeight: 480,
    containingWidth: 320,
    containingHeight: 480,
    fontSize: 20,
    characterWidth: 10,
    safeArea: { top: 0, left: 0, right: 0, bottom: 0 },
  },
  typography: { family: "ui", size: 20 },
  measureText: (text, style, width) => ({
    width: Math.min(width ?? Infinity, (text.length * Number(style.size)) / 2),
    height: Number(style.size),
  }),
};

test("a Link authored as a block keeps its line instead of joining following inline text", () => {
  const link = new Link("https://example.com/", "Details").display("block");
  const following = new Text("After").style("inline");
  const root = new Box().w(200).children([link, following]);
  const scene = new RetainedScene(root.snapshot());
  const layout = new SceneLayout();
  try {
    layout.flush(scene, environment);
    expect(layout.get(link.id).rect.width).toBe(200);
    expect(layout.get(following.id).rect.top).toBeGreaterThanOrEqual(
      layout.get(link.id).rect.bottom,
    );
  } finally {
    layout.dispose();
    scene.dispose();
  }
});

test("a paint transform can be added and cleared across layout flushes", () => {
  const root = new Box().w(100).h(50);
  const scene = new RetainedScene(root.snapshot());
  const layout = new SceneLayout();
  try {
    layout.flush(scene, environment);
    expect(layout.get(root.id).transform).toEqual([1, 0, 0, 1, 0, 0]);
    scene.apply([{ type: "paint", id: root.id, changes: { transform: { scaleX: 2 } } }]);
    layout.flush(scene, environment);
    expect(layout.get(root.id).transform.map((value) => value + 0)).toEqual([2, 0, 0, 2, -50, -25]);
    scene.apply([{ type: "paint", id: root.id, changes: { transform: undefined } }]);
    layout.flush(scene, environment);
    expect(layout.get(root.id).transform).toEqual([1, 0, 0, 1, 0, 0]);
  } finally {
    layout.dispose();
  }
});

test("inline children of a plain block share a line", () => {
  const avatar = new Image().w(16).h(16).inlineFlex();
  const name = new Text("Pat:").style("inline");
  const messageText = new Text("Hello").style("inline");
  const message = new Text().style("inline").child(messageText);
  const time = new Text("10:30").style("inline");
  const row = new Box().w(300).children([avatar, name, message, time]);
  const following = new Text("Next line");
  const root = new Box().flexCol().children([row, following]);
  const scene = new RetainedScene(root.snapshot());
  const layout = new SceneLayout();
  try {
    layout.flush(scene, environment);
    const avatarRect = layout.get(avatar.id).rect;
    const nameRect = layout.get(name.id).rect;
    const messageRect = layout.get(messageText.id).rect;
    const timeRect = layout.get(time.id).rect;
    expect(nameRect.left).toBeGreaterThan(avatarRect.left);
    expect(messageRect.left).toBeGreaterThan(nameRect.left);
    expect(timeRect.left).toBeGreaterThan(messageRect.left);
    expect([nameRect.top, messageRect.top, timeRect.top]).toEqual([
      nameRect.top,
      nameRect.top,
      nameRect.top,
    ]);
    expect(layout.get(following.id).rect.top).toBeGreaterThan(nameRect.top);
  } finally {
    layout.dispose();
  }
});

test("empty text does not make its inline children separate blocks", () => {
  const first = new Text("Add ").style("inline");
  const marked = new Text("Form").style("inline").weight("bold");
  const label = new Text().style("inline").text("").w(200).children([first, marked]);
  const scene = new RetainedScene(label.snapshot());
  const layout = new SceneLayout();
  try {
    layout.flush(scene, environment);
    const firstRect = layout.get(first.id).rect;
    const markedRect = layout.get(marked.id).rect;
    expect(markedRect.left).toBeGreaterThan(firstRect.left);
    expect(markedRect.top).toBe(firstRect.top);
  } finally {
    layout.dispose();
  }
});

test("an inline run in a block hugs its content and follows the block's text alignment", () => {
  // Amp's now-playing marquee measures its strip against the clipped box: a
  // strip stretched to the box would never overflow, so it never scrolled.
  const strip = new Text("A long title that overflows").style("inline").inlineBlock();
  const clipped = new Box().w(100).nowrap().clip().child(strip);
  const label = new Text("Hi").style("inline");
  const centered = new Box().w(100).align("center").child(label);
  const root = new Box().flexCol().children([clipped, centered]);
  const scene = new RetainedScene(root.snapshot());
  const layout = new SceneLayout();
  try {
    // An unwrapped run is as long as its text, as Skia's paragraphs measure it.
    layout.flush(scene, {
      ...environment,
      measureText: (text, style, width) => ({
        width: Math.min(
          style.nowrap ? Infinity : (width ?? Infinity),
          (text.length * Number(style.size)) / 2,
        ),
        height: Number(style.size),
      }),
    });
    expect(layout.get(strip.id).rect.width).toBeGreaterThan(100);
    const labelRect = layout.get(label.id).rect;
    expect(labelRect.width).toBe(20);
    expect(labelRect.left).toBe(40);
  } finally {
    layout.dispose();
  }
});

test("an inline icon keeps its parent's line box and authored alignment", () => {
  const plainIcon = new Icon("gear").w(14).h(14);
  const plain = new Box()
    .w(60)
    .size(12)
    .lineHeight(1.5)
    .padY(3)
    .items("center")
    .justify("center")
    .child(plainIcon);
  const buttonIcon = new Icon("gear").w(14).h(14);
  const button = new Button().w(60).child(buttonIcon);
  const root = new Box().flexCol().children([plain, button]);
  const scene = new RetainedScene(root.snapshot());
  const layout = new SceneLayout();
  try {
    layout.flush(scene, environment);
    for (const [parent, icon, height] of [
      [plain, plainIcon, 24],
      [button, buttonIcon, 26],
    ] as const) {
      const outer = layout.get(parent.id).rect;
      const inner = layout.get(icon.id).rect;
      expect(outer.height).toBe(height);
      expect((inner.left + inner.right) / 2).toBeCloseTo((outer.left + outer.right) / 2);
      expect((inner.top + inner.bottom) / 2).toBeCloseTo((outer.top + outer.bottom) / 2);
    }
  } finally {
    layout.dispose();
  }
});

test("leaf flex text realizes anonymous-item alignment from final available geometry", () => {
  const centeredRow = new Box().flexRow().items("center").w(100).h(30).text("four");
  const aroundRow = new Box().flexRow().justify("around").w(100).h(30).text("four");
  const betweenRow = new Box().flexRow().justify("between").w(100).h(30).text("four");
  const centeredColumn = new Box()
    .flexCol()
    .items("center")
    .justify("end")
    .w(100)
    .h(50)
    .text("four");
  const stretchedColumn = new Box()
    .flexCol()
    .items("stretch")
    .justify("center")
    .textAlign("right")
    .w(100)
    .h(30)
    .text("four");
  const wrappedRow = new Box().flexRow().items("center").w(30).h(50).text("four");
  const overflowingRow = new Box()
    .flexRow()
    .items("center")
    .justify("center")
    .nowrap()
    .w(30)
    .h(10)
    .text("four");
  const overflowingAroundRow = new Box()
    .flexRow()
    .items("center")
    .justify("around")
    .nowrap()
    .w(30)
    .h(10)
    .text("four");
  const plain = new Text("four").w(100).h(30);
  const root = new Box()
    .flow("column")
    .children([
      centeredRow,
      aroundRow,
      betweenRow,
      centeredColumn,
      stretchedColumn,
      wrappedRow,
      overflowingRow,
      overflowingAroundRow,
      plain,
    ]);
  const scene = new RetainedScene(root.snapshot());
  const layout = new SceneLayout();
  const flexEnvironment: SceneLayoutEnvironment = {
    ...environment,
    measureText: (text, style, width) => {
      const naturalWidth = (text.length * Number(style.size)) / 2;
      return {
        width: style.nowrap ? naturalWidth : Math.min(width ?? Infinity, naturalWidth),
        height:
          !style.nowrap && width !== undefined && width < naturalWidth ? 40 : Number(style.size),
      };
    },
  };
  try {
    layout.flush(scene, flexEnvironment);
    const textRect = (widget: Box) => {
      const item = layout.get(widget.id),
        text = requireFixture(item.textRect, "scene-layout.test.ts:238: expected item.textRect");
      return { ...text, left: text.left - item.rect.left, top: text.top - item.rect.top };
    };
    expect(textRect(centeredRow)).toMatchObject({
      left: 0,
      top: 5,
      width: 40,
      height: 20,
    });
    expect(textRect(aroundRow)).toMatchObject({ left: 30, width: 40 });
    expect(textRect(betweenRow)).toMatchObject({ left: 0, width: 40 });
    expect(textRect(centeredColumn)).toMatchObject({
      left: 30,
      top: 30,
      width: 40,
      height: 20,
    });
    expect(textRect(stretchedColumn)).toMatchObject({
      left: 0,
      top: 5,
      width: 100,
      height: 20,
    });
    expect(layout.get(stretchedColumn.id).paint.typography?.align).toBe("right");
    expect(textRect(wrappedRow)).toMatchObject({
      left: 0,
      top: 5,
      width: 30,
      height: 40,
    });
    expect(textRect(overflowingRow)).toMatchObject({
      left: -5,
      top: -5,
      width: 40,
      height: 20,
    });
    expect(layout.get(overflowingRow.id).textClipRect).toEqual(
      layout.get(overflowingRow.id).contentRect,
    );
    expect(textRect(overflowingAroundRow)).toMatchObject({
      left: 0,
      top: -5,
      width: 40,
      height: 20,
    });
    expect(layout.get(plain.id).textRect).toBeUndefined();
  } finally {
    layout.dispose();
    scene.dispose();
  }
});

test("scene layout derives pill topology from the complete retained sibling order", () => {
  const hidden = new Text("structural").hidden();
  const firstPill = setButtonRecipe(new Button(), "segmented-pill-item").text("first");
  const lastPill = setButtonRecipe(new Button(), "segmented-pill-item").text("last");
  const root = new Box("segmented-pill-bar").child(hidden).child(firstPill).child(lastPill);
  const scene = new RetainedScene(root.snapshot());
  const layout = new SceneLayout();
  try {
    layout.flush(scene, environment);
    expect(layout.get(firstPill.id).paint).toMatchObject({
      radius: 0,
      borderRight: { width: 1 },
    });
    expect(layout.get(lastPill.id).paint).toMatchObject({
      radius: 0,
      borderRight: { width: 0 },
    });
    scene.apply([{ type: "children", id: root.id, children: [lastPill.snapshot()] }]);
    layout.flush(scene, environment);
    expect(layout.get(lastPill.id).paint).toMatchObject({
      radius: 0,
      borderRight: { width: 0 },
    });
  } finally {
    layout.dispose();
    scene.dispose();
  }
});

test("root percentages use changing containing extents while nested percentages stay relative", () => {
  let containingWidth = 400;
  let containingHeight = 300;
  const metrics = {
    ...environment.metrics,
    get containingWidth() {
      return containingWidth;
    },
    get containingHeight() {
      return containingHeight;
    },
  };
  const child = new Box().w("50%").h("50%");
  const root = new Box().w("50%").h("50%").child(child);
  const scene = new RetainedScene(root.snapshot());
  const layout = new SceneLayout();
  try {
    layout.flush(scene, { ...environment, metrics });
    expect(layout.get(root.id).rect).toMatchObject({ width: 200, height: 150 });
    expect(layout.get(child.id).rect).toMatchObject({ width: 100, height: 75 });
    expect(scene.get(root.id).state.layout).toMatchObject({
      width: { unit: "percent", value: 50 },
      height: { unit: "percent", value: 50 },
    });
    containingWidth = 600;
    containingHeight = 500;
    layout.flush(scene, { ...environment, metrics });
    expect(layout.get(root.id).rect).toMatchObject({ width: 300, height: 250 });
    expect(layout.get(child.id).rect).toMatchObject({ width: 150, height: 125 });
  } finally {
    layout.dispose();
    scene.dispose();
  }
});

test("an auto-sized root remains intrinsic when containing metrics change", () => {
  const child = new Box().w(37).h(19);
  const root = new Box().child(child);
  const scene = new RetainedScene(root.snapshot());
  const layout = new SceneLayout();
  try {
    layout.flush(scene, environment);
    expect(layout.get(root.id).rect).toMatchObject({ width: 37, height: 19 });
    layout.flush(scene, {
      ...environment,
      metrics: { ...environment.metrics, containingWidth: 900, containingHeight: 700 },
    });
    expect(layout.get(root.id).rect).toMatchObject({ width: 37, height: 19 });
  } finally {
    layout.dispose();
    scene.dispose();
  }
});

test("tabs size an intrinsic parent from their page and still fill a constrained parent", () => {
  let naturalStripHeight: number | undefined;
  for (const height of [undefined, 300, 100]) {
    const page = new Box().flexNone().h(160);
    const hiddenPage = new Box().flexNone().h(500);
    const tabs = new TabbedPane([
      { value: "a", label: "A" },
      { value: "b", label: "B" },
    ])
      .pane("a", page)
      .pane("b", hiddenPage);
    const root = new Box().flexCol().w(300).child(tabs);
    if (height !== undefined) root.h(height);
    const scene = new RetainedScene(root.snapshot());
    const layout = new SceneLayout();
    try {
      layout.flush(scene, environment);
      const stripHeight = layout.get(tabs.strip.id).rect.height;
      naturalStripHeight ??= stripHeight;
      const expected = height ?? stripHeight + 160;
      expect(stripHeight).toBeGreaterThan(0);
      expect(stripHeight).toBeCloseTo(naturalStripHeight);
      expect(layout.get(root.id).rect.height).toBeCloseTo(expected);
      expect(layout.get(tabs.id).rect.height).toBeCloseTo(expected);
      expect(layout.get(tabs.panes.id).rect.height).toBeCloseTo(expected - stripHeight);
    } finally {
      layout.dispose();
      scene.dispose();
      root.dispose();
    }
  }
});

test("Slider root cursor defaults preserve thumb-active separation and authored precedence", () => {
  const resting = new Slider(25);
  const active = new Slider(50);
  const disabled = new Slider(75).control({ enabled: false });
  const authored = new Slider(100).control({ enabled: false }).cursor("crosshair");
  const root = new Box()
    .flow("column")
    .child(resting)
    .child(active)
    .child(disabled)
    .child(authored);
  const scene = new RetainedScene(root.snapshot());
  const layout = new SceneLayout();
  try {
    layout.flush(scene, {
      ...environment,
      interaction: (id) => ({ pressed: id === active.id || id === disabled.id }),
    });

    expect(layout.get(resting.id).paint.cursor).toBe("pointer");
    expect(layout.get(active.id).paint.cursor).toBe("pointer");
    expect(SLIDER_DEFAULTS.thumbCursor).toBe("pointer");
    expect(SLIDER_DEFAULTS.thumbActiveCursor).toBe("grabbing");
    expect(layout.get(disabled.id).paint.cursor).toBe("not-allowed");
    expect(layout.get(disabled.id).paint.opacity).toBe(0.45);
    expect(layout.get(authored.id).paint.cursor).toBe("crosshair");
    expect(layout.get(authored.id).paint.opacity).toBe(0.45);
  } finally {
    layout.dispose();
    scene.dispose();
  }
});

test("scene layout resolves calculated widths against the parent's content box", () => {
  const label = new Text("a deliberately long line").maxW(
    calculatedLength(percent(100), "subtract", px(20)),
  );
  const root = new Box().flow("column").w(200).p(10).child(label);
  const scene = new RetainedScene(root.snapshot()),
    layout = new SceneLayout();
  try {
    layout.flush(scene, environment);
    expect(layout.get(root.id).rect.width).toBe(200);
    expect(layout.get(root.id).contentRect.width).toBe(180);
    expect(layout.get(label.id).rect).toMatchObject({ left: 10, top: 10, width: 160, height: 20 });
    expect(layout.get(root.id).rect.height).toBe(40);
    expect(layout.get(label.id).paint.typography).toMatchObject({ family: "ui", size: 20 });
  } finally {
    layout.dispose();
    scene.dispose();
  }
});

test("scene patches propagate measured content, spans and disposal into Yoga", () => {
  const a = new Text("one"),
    b = new Text("two"),
    c = new Text("three");
  const root = new Box().flow("grid").gridColumns(2).w(200).gap(4).child(a).child(b).child(c);
  const scene = new RetainedScene(root.snapshot()),
    layout = new SceneLayout();
  try {
    layout.flush(scene, environment);
    expect(layout.get(c.id).rect.top).toBe(24);
    scene.apply([
      { type: "layout", id: a.id, changes: { columnSpan: 2 } },
      { type: "paint", id: b.id, changes: { typography: { size: 30 } } },
    ]);
    layout.flush(scene, environment);
    expect(layout.get(a.id).rect.width).toBe(200);
    expect(layout.get(b.id).rect).toMatchObject({ top: 24, height: 30 });
    expect(layout.get(root.id).rect.height).toBe(54);
    scene.apply([{ type: "dispose", id: b.id }]);
    layout.flush(scene, environment);
    expect(layout.size).toBe(3);
    expect(() => layout.get(b.id)).toThrow("not laid out");
    expect(layout.get(root.id).rect.height).toBe(44);
  } finally {
    layout.dispose();
    scene.dispose();
  }
  expect(layout.size).toBe(0);
});

test("inherited letter spacing preserves pixels across a font-size change", () => {
  const inherited = new Text("display").size(26);
  const authored = new Text("button").size(18).letterSpacing(0.05);
  const root = new Box().flow("column").child(inherited).child(authored);
  const scene = new RetainedScene(root.snapshot()),
    layout = new SceneLayout();
  try {
    layout.flush(scene, {
      ...environment,
      typography: { family: "ui", size: 14, letterSpacing: 0.03 },
    });
    const a = requireFixture(
      layout.get(inherited.id).paint.typography,
      "scene-layout.test.ts:500: expected layout.get(inherited.id).paint.typography",
    );
    const b = requireFixture(
      layout.get(authored.id).paint.typography,
      "scene-layout.test.ts:501: expected layout.get(authored.id).paint.typography",
    );
    expect(Number(a.letterSpacing) * Number(a.size)).toBeCloseTo(0.42, 6);
    expect(Number(b.letterSpacing) * Number(b.size)).toBeCloseTo(0.9, 6);
  } finally {
    layout.dispose();
    scene.dispose();
  }
});

test("private collapsed-window layout preserves authored frame and body state", () => {
  const content = new Text("content");
  const root = new Window({ frame: { name: "Layout", width: 200, height: 140 } }).child(content);
  const scene = new RetainedScene(frameOf(root).snapshot()),
    layout = new SceneLayout();
  try {
    layout.flush(scene, environment);
    const expanded = layout.get(windowSystem(root).frameId()).rect;
    const authoredRoot = structuredClone(scene.get(windowSystem(root).frameId()).state.layout);
    const authoredBody = structuredClone(scene.get(root.id).state.layout);

    layout.flush(scene, {
      ...environment,
      frameCollapsed: true,
      windowPresentation: {
        rootId: windowSystem(root).frameId(),
        bodyId: root.id,
        expandedWidth: expanded.width,
      },
    });
    expect(layout.get(windowSystem(root).frameId()).rect).toMatchObject({ width: expanded.width });
    expect(layout.get(windowSystem(root).frameId()).rect.height).toBeLessThan(expanded.height);
    expect(layout.get(root.id).layout.hidden).toBe(true);
    expect(scene.get(windowSystem(root).frameId()).state.layout).toEqual(authoredRoot);
    expect(scene.get(root.id).state.layout).toEqual(authoredBody);

    layout.flush(scene, environment);
    expect(layout.get(windowSystem(root).frameId()).rect).toEqual(expanded);
    expect(layout.get(root.id).layout.hidden).toBe(authoredBody.hidden);
  } finally {
    layout.dispose();
    scene.dispose();
  }
});

test("inactive frame opacity is a default beneath authored Window paint", () => {
  const inherited = new Window({ frame: { name: "Inactive", width: 200, height: 140 } });
  const authored = new Window({ frame: { name: "Authored", width: 200, height: 140 } });
  // Frame paint is renderer-owned: a Window's own fluent styles are content
  // styles, so the authored frame opacity is set on the frame node itself.
  frameOf(authored).opacity(0.63);
  const root = new Box().flow("column").children([frameOf(inherited), frameOf(authored)]);
  const scene = new RetainedScene(root.snapshot()),
    layout = new SceneLayout();
  try {
    layout.flush(scene, { ...environment, frameActive: false });
    expect(layout.get(windowSystem(inherited).frameId()).paint.opacity).toBe(
      FRAME_INACTIVE_OPACITY,
    );
    expect(layout.get(windowSystem(authored).frameId()).paint.opacity).toBe(0.63);

    scene.apply([
      { type: "paint", id: windowSystem(authored).frameId(), changes: { opacity: undefined } },
    ]);
    layout.flush(scene, { ...environment, frameActive: false });
    expect(layout.get(windowSystem(authored).frameId()).paint.opacity).toBe(FRAME_INACTIVE_OPACITY);

    layout.flush(scene, { ...environment, frameActive: true });
    expect(layout.get(windowSystem(inherited).frameId()).paint.opacity).toBeUndefined();
    expect(layout.get(windowSystem(authored).frameId()).paint.opacity).toBeUndefined();
  } finally {
    layout.dispose();
    scene.dispose();
  }
});

test("paper frame presentation restricts title layout and resize hit paint", () => {
  const root = new Window({ frame: { name: "Paper", paper: true, width: 200, height: 140 } });
  const snapshot = frameOf(root).snapshot();
  const titlebar = requireFixture(
    snapshot.children.find((child) => child.kind === "window-titlebar"),
    'scene-layout.test.ts:579: expected snapshot.children.find((child) => child.kind === "window-titlebar")',
  );
  const resize = requireFixture(
    snapshot.children.find((child) => child.kind === "window-resize"),
    'scene-layout.test.ts:580: expected snapshot.children.find((child) => child.kind === "window-resize")',
  );
  expect(titlebar.children.some((child) => child.kind === "window-collapse")).toBe(false);
  const scene = new RetainedScene(snapshot),
    layout = new SceneLayout();
  try {
    layout.flush(scene, { ...environment, frameOptions: { paper: true }, frameActive: false });
    expect(layout.get(titlebar.id).layout.hidden).toBe(true);
    expect(layout.get(titlebar.id).rect.height).toBe(0);
    expect(layout.get(resize.id).layout.hidden).not.toBe(true);
    expect(layout.get(resize.id).paint).toMatchObject({ opacity: 0, pointerEvents: "none" });

    scene.apply([
      { type: "layout", id: titlebar.id, changes: { hidden: true } },
      { type: "paint", id: resize.id, changes: { pointerEvents: "none" } },
    ]);
    layout.flush(scene, { ...environment, frameOptions: { paper: true }, frameActive: true });
    expect(layout.get(titlebar.id).layout.hidden).toBe(true);
    expect(layout.get(resize.id).paint.pointerEvents).toBe("none");
    expect(layout.get(resize.id).paint.opacity).toBeUndefined();

    scene.apply([{ type: "layout", id: titlebar.id, changes: { hidden: undefined } }]);
    layout.flush(scene, { ...environment, frameOptions: { paper: true }, frameActive: true });
    expect(layout.get(titlebar.id).rect.height).toBe(14);
  } finally {
    layout.dispose();
    scene.dispose();
  }
});

test("an active paper window's titlebar takes the paper's stronger stripes and rule", () => {
  const root = new Window({ frame: { name: "Paper", paper: true, width: 200, height: 140 } });
  const snapshot = frameOf(root).snapshot();
  const titlebar = requireFixture(
    snapshot.children.find((child) => child.kind === "window-titlebar"),
    'scene-layout.test.ts:612: expected snapshot.children.find((child) => child.kind === "window-titlebar")',
  );
  const scene = new RetainedScene(snapshot),
    layout = new SceneLayout();
  try {
    layout.flush(scene, { ...environment, frameOptions: { paper: true }, frameActive: true });
    expect(layout.get(titlebar.id).paint).toMatchObject(FRAME_PAPER.activeTitlebar);
    layout.flush(scene, { ...environment, frameActive: true });
    expect(layout.get(titlebar.id).paint.repeatingLinearGradient).toEqual(FRAME_TITLEBAR.stripes);
  } finally {
    layout.dispose();
    scene.dispose();
  }
});

test("client-decorated frame leaves guest chrome and geometry to its content", () => {
  const root = new Window({ frame: { name: "Guest", width: 200, height: 140 } });
  const snapshot = frameOf(root).snapshot();
  const titlebar = requireFixture(
    snapshot.children.find((child) => child.kind === "window-titlebar"),
    'scene-layout.test.ts:629: expected snapshot.children.find((child) => child.kind === "window-titlebar")',
  );
  const resize = requireFixture(
    snapshot.children.find((child) => child.kind === "window-resize"),
    'scene-layout.test.ts:630: expected snapshot.children.find((child) => child.kind === "window-resize")',
  );
  const scene = new RetainedScene(snapshot),
    layout = new SceneLayout();
  try {
    layout.flush(scene, {
      ...environment,
      frameClientDecorated: true,
      frameOptions: {},
      frameActive: true,
      frameGeometry: { width: 200, height: 140 },
    });
    const frame = layout.get(windowSystem(root).frameId());
    expect(frame.paint.background).toBeUndefined();
    expect(frame.paint.border).toBeUndefined();
    expect(layout.get(titlebar.id).layout.hidden).toBe(true);
    expect(layout.get(resize.id).layout.hidden).toBe(true);
    expect(frame.rect.width).toBe(200);
    expect(frame.rect.height).toBe(140);
  } finally {
    layout.dispose();
    scene.dispose();
  }
});

test("collapsed-window presentation uses the latest authored geometry and body lifetime", () => {
  const root = new Window({ frame: { name: "Layout", width: 200, height: 140 } }).child(
    new Text("first"),
  );
  const scene = new RetainedScene(frameOf(root).snapshot()),
    layout = new SceneLayout();
  try {
    layout.flush(scene, environment);
    scene.apply([
      {
        type: "layout",
        id: windowSystem(root).frameId(),
        changes: {
          width: { unit: "px", value: 240 },
          height: { unit: "px", value: 180 },
        },
      },
    ]);
    layout.flush(scene, environment);
    const latest = layout.get(windowSystem(root).frameId()).rect;
    expect(latest).toMatchObject({ width: 240, height: 180 });

    layout.flush(scene, {
      ...environment,
      frameCollapsed: true,
      windowPresentation: {
        rootId: windowSystem(root).frameId(),
        bodyId: root.id,
        expandedWidth: latest.width,
      },
    });
    expect(layout.get(windowSystem(root).frameId()).rect.width).toBe(240);
    expect(layout.get(windowSystem(root).frameId()).rect.height).toBeLessThan(180);

    const replacement = new Window({ frame: { name: "Replacement", width: 240, height: 180 } });
    const replacementBody = replacement.snapshot();
    const children = frameOf(root)
      .snapshot()
      .children.map((child) => (child.id === root.id ? replacementBody : child));
    scene.apply([{ type: "children", id: windowSystem(root).frameId(), children }]);
    layout.flush(scene, environment);
    const refreshed = layout.get(windowSystem(root).frameId()).rect;
    layout.flush(scene, {
      ...environment,
      frameCollapsed: true,
      windowPresentation: {
        rootId: windowSystem(root).frameId(),
        bodyId: replacement.id,
        expandedWidth: refreshed.width,
      },
    });
    expect(layout.get(replacement.id).layout.hidden).toBe(true);
    expect(scene.get(root.id).parent).toBeNull();
    expect(scene.get(root.id).state.layout.hidden).toBeUndefined();
    expect(() => layout.get(root.id)).toThrow("not laid out");
  } finally {
    layout.dispose();
    scene.dispose();
  }
});

test("standalone and nested WindowBody wrappers preserve neutral host sizing", () => {
  const standalone = new WindowBody()
    .boxContent()
    .w(60)
    .h(40)
    .p(5)
    .border(Color.rgb(40, 60, 120), 2);
  const standaloneScene = new RetainedScene(standalone.snapshot());
  const standaloneLayout = new SceneLayout();
  try {
    standaloneLayout.flush(standaloneScene, environment);
    expect(standaloneLayout.windowBodyViewport(standalone.id)).toMatchObject({
      width: 74,
      height: 54,
    });
    expect(standaloneLayout.get(standalone.id).rect).toMatchObject({ width: 74, height: 54 });
  } finally {
    standaloneLayout.dispose();
  }

  const nested = new WindowBody()
    .boxContent()
    .w(60)
    .h(40)
    .p(5)
    .border(Color.rgb(40, 60, 120), 2);
  const root = new Box().flow("column").w(200).child(nested);
  const nestedScene = new RetainedScene(root.snapshot());
  const nestedLayout = new SceneLayout();
  try {
    nestedLayout.flush(nestedScene, environment);
    expect(nestedLayout.windowBodyViewport(nested.id)).toMatchObject({ width: 200, height: 54 });
    expect(nestedLayout.get(nested.id).rect).toMatchObject({ width: 74, height: 54 });
  } finally {
    nestedLayout.dispose();
  }
});

test("flushes touch Yoga only where its input changed", () => {
  const calls = { children: 0, invalidate: 0, measure: 0 };
  // The layout under test's calls: with the layout oracle on
  // (skia-layout-verify.ts), its shadow lays everything out again.
  const count = (key: keyof typeof calls) => {
    if (!layoutVerifyShadowing()) calls[key]++;
  };
  // Both engine compositions use this shared box implementation.
  const proto = EngineLayoutBox.prototype;
  const original = {
    // Capture the original prototype hook; forwarding below supplies the actual receiver.
    // oxlint-disable-next-line typescript/unbound-method
    children: proto.children,
    // Capture the original prototype hook; forwarding below supplies the actual receiver.
    // oxlint-disable-next-line typescript/unbound-method
    invalidate: proto.invalidateMeasurement,
    // Capture the original prototype hook; forwarding below supplies the actual receiver.
    // oxlint-disable-next-line typescript/unbound-method
    measure: proto.measure,
  };
  proto.children = function (...args) {
    count("children");
    original.children.apply(this, args);
  };
  proto.invalidateMeasurement = function () {
    count("invalidate");
    original.invalidate.apply(this);
  };
  proto.measure = function (...args) {
    count("measure");
    original.measure.apply(this, args);
  };
  const reset = () => Object.assign(calls, { children: 0, invalidate: 0, measure: 0 });
  const title = new Text("title"),
    body = new Text("body text"),
    ok = new Button("OK");
  // Start-aligned so each label's box is its measured text width.
  const root = new Box()
    .flow("column")
    .w(400)
    .gap(4)
    .items("start")
    .child(title)
    .child(body)
    .child(ok);
  const scene = new RetainedScene(root.snapshot()),
    layout = new SceneLayout();
  try {
    layout.flush(scene, environment);
    const before = layout.get(body.id).rect;
    // An unchanged flush — what every pointer event used to pay for in full.
    reset();
    layout.flush(scene, environment);
    expect(calls).toEqual({ children: 0, invalidate: 0, measure: 0 });
    // A paint-only change (a hover wash) leaves Yoga alone.
    scene.apply([{ type: "paint", id: ok.id, changes: { background: { token: "accent" } } }]);
    reset();
    layout.flush(scene, environment);
    expect(calls).toEqual({ children: 0, invalidate: 0, measure: 0 });
    expect(layout.get(body.id).rect).toEqual(before);
    // One text change replaces exactly that leaf's JS measurement memo, and its box follows.
    scene.apply([{ type: "content", id: body.id, changes: { text: "a much longer body text" } }]);
    reset();
    layout.flush(scene, environment);
    expect(calls).toEqual({ children: 0, invalidate: 1, measure: 1 });
    expect(layout.get(body.id).rect.width).toBeGreaterThan(before.width);
    // A font-size change re-measures through the retained callback.
    scene.apply([{ type: "paint", id: title.id, changes: { typography: { size: 40 } } }]);
    reset();
    layout.flush(scene, environment);
    expect(calls.invalidate).toBe(1);
    expect(layout.get(title.id).rect.height).toBe(40);
    // Structure changes still rebuild the child lists.
    scene.apply([{ type: "dispose", id: ok.id }]);
    reset();
    layout.flush(scene, environment);
    expect(calls.children).toBeGreaterThan(0);
    expect(() => layout.get(ok.id)).toThrow("not laid out");
    expect(layout.get(body.id).rect.top).toBe(before.top + 20);
  } finally {
    Object.assign(proto, {
      children: original.children,
      invalidateMeasurement: original.invalidate,
      measure: original.measure,
    });
    layout.dispose();
    scene.dispose();
  }
});

test("verticalAlignment places a block box's own text and its children", () => {
  const top = new Text("four").w(100).h(60).verticalAlignment("top");
  const middle = new Text("four").w(100).h(60).verticalAlignment("middle");
  const bottom = new Text("four").w(100).h(60).verticalAlignment("bottom").textAlign("right");
  const pieces = new Box().w(100).h(60).verticalAlignment("bottom");
  const piece = new Text("x").h(20);
  pieces.child(piece);
  const root = new Box().flow("column").children([top, middle, bottom, pieces]);
  const scene = new RetainedScene(root.snapshot());
  const layout = new SceneLayout();
  try {
    layout.flush(scene, environment);
    const textTop = (widget: Text) =>
      (layout.get(widget.id).textRect?.top ?? layout.get(widget.id).contentRect.top) -
      layout.get(widget.id).rect.top;
    expect(textTop(top)).toBe(0);
    expect(textTop(middle)).toBe(20);
    expect(textTop(bottom)).toBe(40);
    expect(layout.get(bottom.id).paint.typography?.align).toBe("right");
    expect(layout.get(piece.id).rect.top - layout.get(pieces.id).rect.top).toBe(40);
  } finally {
    layout.dispose();
  }
});

test("standard buttons center captions at fixed and intrinsic heights, with explicit alignment winning", () => {
  const fixed = new Button("&Connect").w(108).h(40);
  const hug = new Button("Save").w(108).heightSizing("hug");
  const top = new Button("Top").w(108).h(40).verticalAlignment("top");
  const bottom = new Button("Bottom").w(108).h(40).verticalAlignment("bottom");
  const root = new Box().flexCol().children([fixed, hug, top, bottom]);
  const scene = new RetainedScene(root.snapshot());
  const layout = new SceneLayout();
  try {
    layout.flush(scene, environment);
    for (const button of [fixed, hug]) {
      const node = layout.get(button.id);
      const text = node.textRect ?? node.contentRect;
      expect(text.top + text.height / 2).toBe(node.rect.top + node.rect.height / 2);
    }
    expect(layout.get(hug.id).rect.height).toBeLessThan(40);
    expect(layout.get(top.id).textRect?.top ?? layout.get(top.id).contentRect.top).toBe(
      layout.get(top.id).contentRect.top,
    );
    expect(layout.get(bottom.id).textRect?.bottom).toBe(layout.get(bottom.id).contentRect.bottom);
  } finally {
    layout.dispose();
    scene.dispose();
  }
});

test("positioned roots resolve trailing insets, percentages and stretch against the live host", () => {
  const root = new Box().layout({
    position: "fixed",
    width: { unit: "percent", value: 50 },
    height: { unit: "px", value: 28 },
    right: { unit: "percent", value: 10 },
    bottom: { unit: "px", value: 0 },
  });
  const child = new Box().w(10).h(10);
  root.child(child);
  const scene = new RetainedScene(root.snapshot());
  const layout = new SceneLayout();
  try {
    layout.flush(scene, environment);
    expect(layout.get(root.id).rect).toMatchObject({ left: 128, top: 452, width: 160, height: 28 });
    expect(layout.get(child.id).rect).toMatchObject({ left: 128, top: 452 });
    const resized = {
      ...environment,
      metrics: { ...environment.metrics, containingWidth: 1000, containingHeight: 720 },
    };
    layout.flush(scene, resized);
    expect(layout.get(root.id).rect).toMatchObject({ left: 400, top: 692, width: 500, height: 28 });
    scene.apply([
      {
        type: "layout",
        id: root.id,
        changes: {
          width: undefined,
          height: undefined,
          position: "absolute",
          left: { unit: "percent", value: 10 },
          right: { unit: "percent", value: 20 },
          top: { unit: "percent", value: 25 },
          bottom: { unit: "percent", value: 10 },
        },
      },
    ]);
    layout.flush(scene, resized);
    expect(layout.get(root.id).rect).toMatchObject({
      left: 100,
      top: 180,
      width: 700,
      height: 468,
    });
    layout.flush(scene, environment);
    expect(layout.get(root.id).rect).toMatchObject({ left: 32, top: 120, width: 224, height: 312 });
    scene.apply([
      {
        type: "layout",
        id: root.id,
        changes: {
          position: "relative",
          left: undefined,
          right: undefined,
          top: undefined,
          bottom: undefined,
        },
      },
    ]);
    layout.flush(scene, environment);
    expect(layout.get(root.id).rect).toMatchObject({ left: 0, top: 0, width: 10, height: 10 });
  } finally {
    layout.dispose();
    scene.dispose();
  }
});

test("row text flex items realize content minima while authored constraints remain authoritative", () => {
  const rows = [
    { name: "automatic", label: new Text("long word").grow(), width: 40 },
    { name: "explicit zero", label: new Text("long word").grow().minW(0), width: 20 },
    { name: "explicit minimum", label: new Text("long word").grow().minW(12), width: 20 },
    { name: "specified width", label: new Text("long word").grow().w(15), width: 20 },
    { name: "maximum", label: new Text("long word").grow().maxW(15), width: 15 },
    {
      name: "hidden overflow",
      label: new Text("long word").grow().layout({ overflowX: "hidden" }),
      width: 20,
    },
    {
      name: "auto overflow",
      label: new Text("long word").grow().layout({ overflowX: "auto" }),
      width: 20,
    },
    {
      name: "scroll overflow",
      label: new Text("long word").grow().layout({ overflowX: "scroll" }),
      width: 20,
    },
    {
      name: "computed scroll overflow",
      label: new Text("long word").grow().layout({ overflowY: "auto" }),
      width: 20,
    },
  ];
  const root = new Box()
    .flow("column")
    .children(rows.map(({ label }) => new Box().flexRow().w(20).child(label)));
  const scene = new RetainedScene(root.snapshot());
  const layout = new SceneLayout();
  try {
    layout.flush(scene, {
      ...environment,
      intrinsicText: () => ({ minWidth: 40, maxWidth: 90 }),
    });
    for (const { name, label, width } of rows) {
      expect({ name, width: layout.get(label.id).rect.width }).toEqual({ name, width });
    }
    expect(scene.get(rows[0].label.id).state.layout.minWidth).toBeUndefined();
  } finally {
    layout.dispose();
    scene.dispose();
  }
});

test("automatic text minima include border-box edges but not content-box edges", () => {
  const border = new Text("word").grow().boxBorder().padX(5).border({ token: "foreground" }, 1);
  const content = new Text("word")
    .grow()
    .layout({ boxSizing: "content-box" })
    .padX(5)
    .border({ token: "foreground" }, 1);
  const root = new Box()
    .flow("column")
    .children([border, content].map((label) => new Box().flexRow().w(20).child(label)));
  const scene = new RetainedScene(root.snapshot());
  const layout = new SceneLayout();
  try {
    layout.flush(scene, { ...environment, intrinsicText: () => ({ minWidth: 40, maxWidth: 40 }) });
    expect(layout.get(border.id).rect.width).toBe(52);
    expect(layout.get(content.id).rect.width).toBe(52);
    expect(layout.get(border.id).contentRect.width).toBe(40);
    expect(layout.get(content.id).contentRect.width).toBe(40);
  } finally {
    layout.dispose();
    scene.dispose();
  }
});

test("text intrinsic minima reuse leaf identity and update for text, typography and styled ranges", () => {
  const label = new Text("word").grow();
  const root = new Box().flexRow().w(20).child(label);
  const scene = new RetainedScene(root.snapshot());
  const layout = new SceneLayout();
  let calls = 0;
  const shapedEnvironment: SceneLayoutEnvironment = {
    ...environment,
    intrinsicText: (value, style, styled) => {
      // Not the layout oracle's shadow (skia-layout-verify.ts), which measures again.
      if (!layoutVerifyShadowing()) calls++;
      const minWidth = value.length * Number(style.size) * (styled?.ranges[0]?.format.scale ?? 1);
      return { minWidth, maxWidth: minWidth };
    },
  };
  try {
    layout.flush(scene, shapedEnvironment);
    expect(calls).toBe(1);
    expect(layout.get(label.id).rect.width).toBe(80);
    layout.flush(scene, shapedEnvironment);
    expect(calls).toBe(1);
    scene.apply([{ type: "content", id: label.id, changes: { text: "longer" } }]);
    layout.flush(scene, shapedEnvironment);
    expect(calls).toBe(2);
    expect(layout.get(label.id).rect.width).toBe(120);
    scene.apply([{ type: "paint", id: label.id, changes: { typography: { size: 10 } } }]);
    layout.flush(scene, shapedEnvironment);
    expect(calls).toBe(3);
    expect(layout.get(label.id).rect.width).toBe(60);
    scene.apply([
      {
        type: "content",
        id: label.id,
        changes: {
          styledText: {
            text: "longer",
            ranges: [{ start: 0, end: 6, format: { scale: 2 } }],
            links: [],
          },
        },
      },
    ]);
    layout.flush(scene, shapedEnvironment);
    expect(calls).toBe(4);
    expect(layout.get(label.id).rect.width).toBe(120);
    scene.apply([
      { type: "layout", id: label.id, changes: { minWidth: { unit: "px", value: 0 } } },
    ]);
    layout.flush(scene, shapedEnvironment);
    expect(calls).toBe(4);
    expect(layout.get(label.id).rect.width).toBe(20);
    scene.apply([{ type: "layout", id: label.id, changes: { minWidth: undefined } }]);
    layout.flush(scene, shapedEnvironment);
    expect(calls).toBe(4);
    expect(layout.get(label.id).rect.width).toBe(120);
  } finally {
    layout.dispose();
    scene.dispose();
  }
});

test("hidden ancestors suppress intrinsic and aligned text placement until shown", () => {
  const row = new Box().flexRow().text("row words");
  const column = new Box().flexCol().text("column words");
  const aligned = new Box().layout({ verticalAlignment: "middle" }).text("aligned words");
  const parent = new Box().flexRow().w(300).h(50).hidden().children([row, column, aligned]);
  const root = new Box().flow("column").child(parent);
  const scene = new RetainedScene(root.snapshot());
  const layout = new SceneLayout();
  const calls: string[] = [];
  const measuredEnvironment: SceneLayoutEnvironment = {
    ...environment,
    intrinsicText: (value) => {
      calls.push(value);
      return { minWidth: 30, maxWidth: 100 };
    },
    measureText: (value, style, width) => {
      calls.push(value);
      return environment.measureText(value, style, width);
    },
  };
  try {
    layout.flush(scene, measuredEnvironment);
    expect(calls).toEqual([]);
    for (const child of [row, column, aligned]) {
      expect(layout.get(child.id).rect).toMatchObject({ width: 0, height: 0 });
      expect(layout.get(child.id).textRect).toBeUndefined();
    }
    scene.apply([{ type: "layout", id: parent.id, changes: { hidden: false } }]);
    layout.flush(scene, measuredEnvironment);
    for (const child of [row, column, aligned]) {
      expect(layout.get(child.id).rect.width).toBeGreaterThan(0);
      expect(layout.get(child.id).textRect).toBeDefined();
    }
    expect(new Set(calls)).toEqual(new Set(["row words", "column words", "aligned words"]));
  } finally {
    layout.dispose();
    scene.dispose();
  }
});

test("dialog sizing and mobile chrome are shared layout policy without DOM styles", () => {
  for (const mobile of [false, true]) {
    const options = {
      name: "Alert",
      dialog: "alert" as const,
      mobile,
      noMinimize: true,
      noMaximize: true,
    };
    const window = new Window({ frame: options }).child(new Text("A long message ".repeat(50)));
    const snapshot = frameOf(window).snapshot();
    const title = requireFixture(
      snapshot.children.find((child) => child.kind === "window-titlebar"),
      'scene-layout.test.ts:1106: expected snapshot.children.find((child) => child.kind === "window-titlebar")',
    );
    expect(title.children.some((child) => child.kind === "window-collapse")).toBe(false);
    const close = requireFixture(
      title.children.find((child) => child.kind === "window-close"),
      'scene-layout.test.ts:1108: expected title.children.find((child) => child.kind === "window-close")',
    );
    const scene = new RetainedScene(snapshot),
      layout = new SceneLayout();
    try {
      layout.flush(scene, { ...environment, frameOptions: options, frameActive: false });
      expect(layout.get(title.id).rect.height).toBe(mobile ? 44 : 20);
      expect(layout.get(close.id).rect.width).toBe(mobile ? 40 : 11);
      const rect = layout.get(snapshot.id).rect;
      expect(rect.width).toBeGreaterThanOrEqual(280);
      expect(rect.width).toBeLessThanOrEqual(mobile ? 296 : 440);
      expect(rect.height).toBeLessThanOrEqual(448);
      expect(layout.get(snapshot.id).paint.opacity).toBeUndefined();
      if (mobile) {
        expect(layout.get(close.id).frameTouchDialog).toBe(true);
        expect(snapshot.children.some((child) => child.kind === "window-resize")).toBe(false);
      }
    } finally {
      layout.dispose();
      scene.dispose();
      window.dispose();
    }
  }

  // Resizable / growBody dialogs (like File Picker) still fill the mobile viewport edge-to-edge.
  const fullOptions = {
    name: "Picker",
    dialog: "resizable" as const,
    mobile: true,
    noMinimize: true,
    noMaximize: true,
    noResize: true,
  };
  const fullWin = new Window({ frame: fullOptions }).child(new Text("Files"));
  const fullSnap = frameOf(fullWin).snapshot();
  const fullScene = new RetainedScene(fullSnap),
    fullLayout = new SceneLayout();
  try {
    fullLayout.flush(fullScene, { ...environment, frameOptions: fullOptions, frameActive: false });
    expect(fullLayout.get(fullSnap.id).rect).toMatchObject({
      left: 0,
      top: 0,
      width: 320,
      height: 480,
    });
    expect(fullLayout.get(fullSnap.id).paint.borderTop?.width).toBe(0);
    expect(fullLayout.get(fullSnap.id).paint.borderLeft?.width).toBe(0);
    expect(fullLayout.get(fullSnap.id).paint.borderRight?.width).toBe(0);
  } finally {
    fullLayout.dispose();
    fullScene.dispose();
    fullWin.dispose();
  }
});

test("an alert gets wider for its buttons, as far as it may, and what it says does not", () => {
  const measured = (maxWidth?: number, viewportWidth = 1024) => {
    const options = {
      name: "Question",
      dialog: "alert" as const,
      ...(maxWidth === undefined ? {} : { maxWidth }),
    };
    const words = new Box().maxW(438).child(new Text("A long message ".repeat(20)));
    const buttons = ["Block", "Always Allow", "Allow Once", "Don't Allow"].map((label) =>
      new Button(label).size(20),
    );
    const window = new Window({ frame: options })
      .child(words)
      .child(new Box().flexRow().flexWrap("wrap").flexNone().gap(8).padX(16).children(buttons));
    const snapshot = frameOf(window).snapshot();
    const scene = new RetainedScene(snapshot);
    const layout = new SceneLayout();
    try {
      layout.flush(scene, {
        ...environment,
        metrics: { ...environment.metrics, viewportWidth, containingWidth: viewportWidth },
        frameOptions: options,
        frameActive: false,
      });
      const width = (id: Parameters<typeof layout.get>[0]) => layout.get(id).rect.width;
      return {
        frame: width(snapshot.id),
        words: width(words.id),
        buttons: buttons.map((each) => width(each.id)),
        lines: new Set(buttons.map((each) => layout.get(each.id).rect.top)).size,
      };
    } finally {
      layout.dispose();
      scene.dispose();
      window.dispose();
    }
  };
  const narrow = measured();
  const wide = measured(640);
  expect(narrow.frame).toBe(440);
  expect(wide.frame).toBeGreaterThan(440);
  expect(wide.frame).toBeLessThan(640);
  expect(wide.words).toBe(438);
  // 10 px a character, and what a button adds round them.
  expect(wide.buttons[1]).toBeGreaterThan("Always Allow".length * 10);
  expect(wide.lines).toBe(1);
  // Where the buttons do not fit, they take another line, none of them broken.
  expect(narrow.buttons).toEqual(wide.buttons);
  expect(narrow.lines).toBe(2);
  const small = measured(640, 420);
  expect(small.frame).toBe(420 - 24);
  expect(small.buttons).toEqual(wide.buttons);
  expect(small.lines).toBeGreaterThan(1);
});

test("phone windows give editable fields the same touch sizes as the DOM", () => {
  const field = new Input().w(120);
  const area = new TextArea().w(120).h(40);
  const root = new Box().flexRow().items("start").w(320).h(100).child(field).child(area);
  const scene = new RetainedScene(root.snapshot());
  const layout = new SceneLayout();
  try {
    layout.flush(scene, { ...environment, frameOptions: { mobile: false } });
    expect(layout.get(field.id).rect.height).toBe(26);
    expect(layout.get(area.id).rect.height).toBe(40);

    layout.flush(scene, { ...environment, frameOptions: { mobile: true } });
    expect(layout.get(field.id).rect.height).toBe(44);
    expect(layout.get(area.id).rect.height).toBe(88);
    expect(layout.get(field.id).paint.typography?.size).toBe(18);
    expect(layout.get(area.id).paint.typography?.size).toBe(18);
  } finally {
    layout.dispose();
    scene.dispose();
  }
});

test("sheet content determines height without a hidden titlebar band", () => {
  const window = new Window({ frame: { name: "Sheet", sheet: true, noResize: true } }).child(
    new Box().w(600).h(80),
  );
  const snapshot = frameOf(window).snapshot();
  expect(snapshot.children.map((child) => child.kind)).toEqual(["window-body"]);
  const scene = new RetainedScene(snapshot),
    layout = new SceneLayout();
  try {
    layout.flush(scene, environment);
    const rect = layout.get(snapshot.id).rect;
    expect(rect.width).toBe(296);
    expect(rect.height).toBe(81);
  } finally {
    layout.dispose();
    scene.dispose();
    window.dispose();
  }
});

test("mobile group layout opts into stacked panels without app identities", () => {
  for (const mobileGroupStack of [false, true]) {
    const window = new Window({
      frame: { name: "Panel", group: "example", mobile: true, mobileGroupStack },
    });
    const snapshot = frameOf(window).snapshot();
    const scene = new RetainedScene(snapshot),
      layout = new SceneLayout();
    try {
      layout.flush(scene, environment);
      expect(layout.get(snapshot.id).layout.hidden === true).toBe(!mobileGroupStack);
      expect(snapshot.children.map((child) => child.kind)).toEqual(["window-body"]);
    } finally {
      layout.dispose();
      scene.dispose();
      window.dispose();
    }
  }
});

test("an absolute box is placed against its nearest positioned ancestor, as in CSS", () => {
  const strip = () =>
    new Box().layout({
      position: "absolute",
      right: { unit: "px", value: 0 },
      top: { unit: "px", value: 0 },
      width: { unit: "px", value: 4 },
      height: { unit: "px", value: 4 },
    });
  // A static box is not a containing block; a relative or sticky one is.
  const loose = strip();
  const inStatic = new Box().w(50).h(20).child(loose);
  const held = strip();
  const sticky = new Box().w(50).h(20).sticky().child(held);
  const root = new Box().relative().w(200).h(100).flexRow().children([inStatic, sticky]);
  const scene = new RetainedScene(root.snapshot());
  const layout = new SceneLayout();
  try {
    layout.flush(scene, environment);
    expect(layout.get(loose.id).rect).toMatchObject({ left: 196, top: 0 });
    // The row centres the sticky box (top 40); the strip sits at its corner.
    expect(layout.get(held.id).rect).toMatchObject({ left: 96, top: 40 });
  } finally {
    layout.dispose();
    scene.dispose();
  }
});

test("an absolute box's percentage offset resolves against the padding box, as in CSS", () => {
  // A Select: border 1, padding 4 22 4 6, 34 tall; its caret at top 50%,
  // margin-top -7, 14 tall sits centred: 1 + 32 / 2 - 7 = 10.
  const caret = new Box()
    .absolute()
    .layout({ top: { unit: "percent", value: 50 } })
    .right(3)
    .mT(-7)
    .w(14)
    .h(14);
  const select = new Box("select")
    .layout({ boxSizing: "border-box", padding: { top: 4, right: 22, bottom: 4, left: 6 } })
    .paint({ border: { width: 1, pattern: "solid", color: { token: "accent", opacity: 1 } } })
    .w(100)
    .h(34)
    .child(caret);
  const scene = new RetainedScene(new Box().w(200).h(100).child(select).snapshot());
  const layout = new SceneLayout();
  try {
    layout.flush(scene, environment);
    const box = layout.get(select.id).rect;
    expect(layout.get(caret.id).rect.top - box.top).toBe(10);
    expect(box.right - layout.get(caret.id).rect.right).toBe(4);
  } finally {
    layout.dispose();
    scene.dispose();
  }
});

test("a Select in a row hugs its label, as a browser select sizes to its text", async () => {
  const { Select } = await import("../../gui/internal/widgets/select.ts");
  const select = new Select([{ value: "P", label: "Paragraph" }]);
  const label = select.snapshot().children[0];
  const root = new Box().flexRow().wrap().w(300).child(select);
  const scene = new RetainedScene(root.snapshot());
  const layout = new SceneLayout();
  const env = {
    ...environment,
    intrinsicText: (text: string) => ({ minWidth: 0, maxWidth: 7 * text.length }),
  };
  try {
    layout.flush(scene, env);
    // The label is filled in after the first layout, as Page's are.
    scene.apply([{ type: "content", id: label.id, changes: { text: "Paragraph" } }]);
    layout.flush(scene, env);
    // Nine characters at 7px, 6 + 3 padding, two 1px borders, a 14px caret.
    expect(layout.get(label.id).rect.width).toBe(63);
    expect(layout.get(select.id).rect.width).toBe(88);
  } finally {
    layout.dispose();
    scene.dispose();
  }
});

test("a block scroll pane's column keeps its blocks' natural heights and overflows", async () => {
  const { MarkdownView } = await import("../../gui/internal/widgets/markdown-view.ts");
  const { markdownDocument } = await import("../../gui/styled-document.ts");
  // Help's article: a MarkdownView in a block scrollY() pane, taller than it.
  const article = new MarkdownView(
    markdownDocument(
      Array.from(
        { length: 12 },
        (_, i) => `## Heading ${String(i)}\n\nParagraph ${String(i)}.`,
      ).join("\n\n"),
    ),
  );
  const pane = new Box().grow().minH(0).scrollY().child(article);
  const root = new Box().flexCol().w(300).h(200).child(pane);
  const scene = new RetainedScene(root.snapshot());
  const layout = new SceneLayout();
  try {
    layout.flush(scene, environment);
    expect(layout.get(pane.id).rect.height).toBe(200);
    const blocks = article.childNodes.map((block) => layout.get(block.id));
    expect(blocks.length).toBe(24);
    // Every block is its one measured line (the fake measures a line at the
    // font size), never squeezed.
    for (const block of blocks)
      expect(block.rect.height).toBe(Number(block.paint.typography?.size));
    // The article is its content: blocks, their spacing and its padding.
    const view = layout.get(article.id);
    const padding = (view.layout.paddingTop ?? 0) + (view.layout.paddingBottom ?? 0);
    const spaced = blocks.reduce(
      (sum, block) => sum + block.rect.height + (block.layout.margin?.bottom ?? 0),
      0,
    );
    expect(view.rect.height).toBe(spaced + padding);
    expect(view.rect.height).toBeGreaterThan(200);
  } finally {
    layout.dispose();
    scene.dispose();
  }
});

test("children of a block box never shrink; column items shrink only as far as they allow", () => {
  const texts = () => Array.from({ length: 10 }, (_, i) => new Text(`row ${String(i)}`));
  // A block box: no flex item, so its children keep their size (DOM block).
  const block = new Box().w(300).h(100).children(texts());
  // A column: items have min-height:auto and overflow rather than shrink...
  const column = new Box().flexCol().w(300).h(100).children(texts());
  // ...unless they say how small they may get, or are scroll containers.
  const permitted = new Box()
    .flexCol()
    .w(300)
    .h(100)
    .children(texts().map((text) => text.minH(0)));
  const scrollers = new Box()
    .flexCol()
    .w(300)
    .h(100)
    .children(texts().map((text) => text.scrollY()));
  const root = new Box().flexCol().children([block, column, permitted, scrollers]);
  const scene = new RetainedScene(root.snapshot());
  const layout = new SceneLayout();
  try {
    layout.flush(scene, environment);
    const heights = (box: Box) => box.childNodes.map((child) => layout.get(child.id).rect.height);
    expect(heights(block)).toEqual(Array.from({ length: 10 }, () => 20));
    expect(heights(column)).toEqual(Array.from({ length: 10 }, () => 20));
    expect(heights(permitted)).toEqual(Array.from({ length: 10 }, () => 10));
    expect(heights(scrollers)).toEqual(Array.from({ length: 10 }, () => 10));
    for (const box of [block, column, permitted, scrollers])
      expect(layout.get(box.id).rect.height).toBe(100);
  } finally {
    layout.dispose();
    scene.dispose();
  }
});

test("Tree rows in a scroll pane keep their height however long the tree", async () => {
  const { Tree } = await import("../../gui/internal/widgets/tree.ts");
  const tree = new Tree().nodes(
    Array.from({ length: 30 }, (_, i) => ({
      id: `n${String(i)}`,
      label: `Node ${String(i)}`,
      icon: "file",
    })),
  );
  // Help's Contents pane.
  const pane = new Box().grow().minH(0).scrollY().child(tree);
  const root = new Box().flexCol().w(200).h(200).child(pane);
  const scene = new RetainedScene(root.snapshot());
  const layout = new SceneLayout();
  try {
    layout.flush(scene, environment);
    const rows: string[] = [];
    scene.walk((node) => {
      if (node.state.semantics.role === "treeitem") rows.push(node.id);
    });
    expect(rows.length).toBe(30);
    // padY(3) around the 16px icon and label line: the DOM's 22px row, not a
    // squeezed one.
    for (const id of rows) expect(layout.get(id).rect.height).toBe(22);
  } finally {
    layout.dispose();
    scene.dispose();
  }
});

test("a column's content-sized children keep their content height and overflow it, as CSS min-height: auto does", () => {
  const block = () => new Box().child(new Box().h(60).flexNone());
  const kept = [block(), block(), block()];
  const text = new Text("header");
  const column = new Box()
    .flexCol()
    .w(100)
    .h(100)
    .scrollY()
    .children([text, ...kept]);
  // The escapes: an explicit zero minimum, a basis of the child's own
  // (grow()), and a scroll container all shrink, as in the DOM.
  const zero = [block().minH(0), block().minH(0), block().minH(0)];
  const zeroColumn = new Box().flexCol().w(100).h(90).children(zero);
  const grown = new Box().grow().child(new Box().h(60).flexNone());
  const scroller = new Box().scrollY().child(new Box().h(60).flexNone());
  const escapeColumn = new Box().flexCol().w(100).h(40).children([grown, scroller]);
  // A block container's children do not shrink either.
  const inBlock = [block(), block()];
  const blockBox = new Box().block().w(100).h(50).children(inBlock);
  // A row is left alone: its children still shrink to fit.
  const inRow = [new Box().w(60), new Box().w(60)];
  const row = new Box().flexRow().w(100).h(20).children(inRow);
  const root = new Box().flow("column").children([column, zeroColumn, escapeColumn, blockBox, row]);
  const scene = new RetainedScene(root.snapshot());
  const layout = new SceneLayout();
  try {
    layout.flush(scene, environment);
    const rect = (w: Box | Text) => layout.get(w.id).rect;
    expect(rect(column).height).toBe(100);
    expect(rect(text).height).toBe(20);
    expect(kept.map((w) => rect(w).height)).toEqual([60, 60, 60]);
    expect(kept.map((w) => rect(w).top - rect(column).top)).toEqual([20, 80, 140]);
    expect(zero.map((w) => rect(w).height)).toEqual([30, 30, 30]);
    expect(rect(grown).height + rect(scroller).height).toBe(40);
    expect(rect(scroller).height).toBeLessThan(60);
    expect(inBlock.map((w) => rect(w).height)).toEqual([60, 60]);
    expect(inRow.map((w) => rect(w).width)).toEqual([50, 50]);
  } finally {
    layout.dispose();
    scene.dispose();
  }
});

// #1557: a pass is settled when what it read from the pass before (each
// containing block's size, viewports, inline heights) is what it produced. A
// scroll moves every box but changes no containing block, so it takes one
// pass; a containing block that changes size still takes another.
test("a flush that only moves boxes settles in one pass", () => {
  const rows = Array.from({ length: 20 }, (_, index) => new Text(`Row ${String(index)}`).w("50%"));
  const scroller = new Box().flexCol().w(200).h(100).scrollY().children(rows);
  const root = new Box().flexCol().child(scroller);
  const scene = new RetainedScene(root.snapshot());
  const layout = new SceneLayout();
  let top = 0;
  const scrolled: SceneLayoutEnvironment = {
    ...environment,
    scrollOffset: (id) => (id === scroller.id ? { left: 0, top } : undefined),
  };
  try {
    layout.flush(scene, scrolled);
    const before = layout.get(rows[5].id).rect;
    const contentBefore = layout.get(rows[5].id).contentRect;
    top = 44;
    layout.flush(scene, scrolled);
    expect(layout.lastFlushPasses).toBe(1);
    expect(layout.get(rows[5].id).rect).toMatchObject({
      top: before.top - 44,
      width: before.width,
      height: before.height,
    });
    expect(layout.get(rows[5].id).contentRect).toEqual({
      ...contentBefore,
      top: contentBefore.top - 44,
      bottom: contentBefore.bottom - 44,
    });
    // A wider scroller changes every row's containing block: the rows' 50%
    // (of the width beside the scroll bar) is only right after a second pass.
    scene.apply([{ type: "layout", id: scroller.id, changes: { width: px(300) } }]);
    layout.flush(scene, scrolled);
    expect(layout.lastFlushPasses).toBe(2);
    expect(layout.get(rows[5].id).rect.width).toBe((300 - 16) / 2);
  } finally {
    layout.dispose();
    scene.dispose();
  }
});

test("a menu's rows hug their growing labels through the stretched column of a fit-content surface", () => {
  // The menu engine's level: a fixed surface, a column with a 120px minimum,
  // rows stretched across it, each an icon and a `grow()` label. A browser
  // sizes the column to its widest label; Skia measured every label at its
  // zero basis and wrapped "Tile Window Left" onto three lines.
  const wrapping: SceneLayoutEnvironment = {
    ...environment,
    measureText: (text, style, width) => {
      const natural = (text.length * Number(style.size)) / 2;
      const lines =
        width !== undefined && width < natural ? Math.ceil(natural / Math.max(1, width)) : 1;
      return { width: Math.min(width ?? Infinity, natural), height: Number(style.size) * lines };
    },
  };
  const menuRow = (label: Text, icon: boolean) => {
    const row = new Box().flexRow().gap(8).padX(10).padY(6);
    if (icon) row.child(new Icon("close"));
    return row.child(label);
  };
  const long = new Text("Tile Window Left").style("inline").grow();
  const short = new Text("Close").style("inline").grow();
  const column = new Box()
    .flexCol()
    .minW(120)
    .children([menuRow(long, true), menuRow(short, false)]);
  // A surface is the root of its own scene, as a menu level is.
  const surface = new Box().fixed().left(10).top(10).child(column);
  const scene = new RetainedScene(surface.snapshot());
  const layout = new SceneLayout();
  // The same rows in a column of a set width still wrap: it does not hug.
  const narrowLabel = new Text("Tile Window Left").style("inline").grow();
  const narrow = new Box()
    .fixed()
    .left(10)
    .top(10)
    .w(100)
    .child(new Box().flexCol().child(menuRow(narrowLabel, true)));
  const narrowScene = new RetainedScene(narrow.snapshot());
  const narrowLayout = new SceneLayout();
  try {
    layout.flush(scene, wrapping);
    narrowLayout.flush(narrowScene, wrapping);
    const label = layout.get(long.id).rect;
    // Sixteen characters at 10px, on one line.
    expect(label.width).toBe(160);
    expect(label.height).toBe(20);
    // Padding 10 + icon + gap 8 + label + padding 10.
    expect(layout.get(surface.id).rect.width).toBe(
      label.right - layout.get(surface.id).rect.left + 10,
    );
    // A shorter row's label grows to the same right edge.
    expect(layout.get(short.id).rect.right).toBe(label.right);
    expect(narrowLayout.get(narrowLabel.id).rect.height).toBeGreaterThan(20);
  } finally {
    layout.dispose();
    scene.dispose();
    narrowLayout.dispose();
    narrowScene.dispose();
  }
});

test("two growing items in a row that only hugs through its containers split it equally", () => {
  // A fit-content surface widened by a 400px sibling: the row is stretched
  // to 400 and its two zero-basis items share it, as in CSS — not sized by
  // the sum of their contents.
  const short = new Text("A").style("inline").grow();
  const long = new Text("A much longer label").style("inline").grow();
  const row = new Box().flexRow().children([short, long]);
  const surface = new Box()
    .fixed()
    .left(0)
    .top(0)
    .child(new Box().flexCol().children([row, new Box().w(400).h(10)]));
  const scene = new RetainedScene(surface.snapshot());
  const layout = new SceneLayout();
  try {
    layout.flush(scene, environment);
    expect(layout.get(row.id).rect.width).toBe(400);
    expect(layout.get(short.id).rect.width).toBe(200);
    expect(layout.get(long.id).rect.width).toBe(200);
  } finally {
    layout.dispose();
    scene.dispose();
  }
});

// The placement memo compares a node's own inputs, its parent's and its
// grandparent's layout; `hugsThrough` (a grow-zero-basis item whose row hugs
// through its containers, and which is the row's only grower) also reads the
// row's other children and every ancestor above, so a reused placement
// re-checks it. These two passes change exactly one such input each.
test("a sibling that starts growing turns a hugging label back to the equal split", () => {
  const short = new Text("A").style("inline").grow();
  const long = new Text("A much longer label").style("inline");
  const row = new Box().flexRow().children([short, long]);
  const surface = new Box()
    .fixed()
    .left(0)
    .top(0)
    .child(new Box().flexCol().children([row, new Box().w(400).h(10)]));
  const scene = new RetainedScene(surface.snapshot());
  const layout = new SceneLayout();
  try {
    layout.flush(scene, environment);
    // The only grower hugs through the stretched column: it keeps its
    // content basis and takes the row's slack, beside the sibling's content.
    expect(layout.get(long.id).rect.width).toBe(190);
    expect(layout.get(short.id).rect.width).toBe(210);
    scene.apply([{ type: "layout", id: long.id, changes: { grow: 1, basis: px(0) } }]);
    layout.flush(scene, environment);
    // Two growers: zero bases split the row equally.
    expect(layout.get(short.id).rect.width).toBe(200);
    expect(layout.get(long.id).rect.width).toBe(200);
  } finally {
    layout.dispose();
    scene.dispose();
  }
});

test("a great-grandparent that stops having a width lets a growing label hug through it", () => {
  const wrapping: SceneLayoutEnvironment = {
    ...environment,
    measureText: (text, style, width) => {
      const natural = (text.length * Number(style.size)) / 2;
      const lines =
        width !== undefined && width < natural ? Math.ceil(natural / Math.max(1, width)) : 1;
      return { width: Math.min(width ?? Infinity, natural), height: Number(style.size) * lines };
    },
  };
  const label = new Text("Tile Window Left").style("inline").grow();
  const row = new Box().flexRow().child(label);
  const column = new Box().flexCol().child(row);
  // The label's parent is the row, its grandparent the column: the box that
  // decides whether they hug is one further out.
  const outer = new Box().w(100).child(column);
  const surface = new Box().fixed().left(0).top(0).child(outer);
  const scene = new RetainedScene(surface.snapshot());
  const layout = new SceneLayout();
  try {
    layout.flush(scene, wrapping);
    // A box of 100px does not hug: the zero basis wraps the label to it.
    expect(layout.get(label.id).rect.width).toBe(100);
    expect(layout.get(label.id).rect.height).toBeGreaterThan(20);
    scene.apply([{ type: "layout", id: outer.id, changes: { width: undefined } }]);
    layout.flush(scene, wrapping);
    // Fit-content now: the label hugs through the column, one line.
    expect(layout.get(label.id).rect.width).toBe(160);
    expect(layout.get(label.id).rect.height).toBe(20);
  } finally {
    layout.dispose();
    scene.dispose();
  }
});

test("text measured with old faces measures again once the faces change", () => {
  let advance = 10;
  const faces: SceneLayoutEnvironment = {
    ...environment,
    measureText: (text, style) => ({ width: text.length * advance, height: Number(style.size) }),
  };
  const label = new Text("mono");
  const root = new Box().flexRow().items("start").child(label);
  const scene = new RetainedScene(root.snapshot());
  const layout = new SceneLayout();
  try {
    layout.flush(scene, faces);
    expect(layout.get(label.id).rect.width).toBe(40);
    advance = 12;
    // Same inputs: the measurement is kept.
    layout.flush(scene, faces);
    expect(layout.get(label.id).rect.width).toBe(40);
    layout.invalidateTextMeasurements();
    layout.flush(scene, faces);
    expect(layout.get(label.id).rect.width).toBe(48);
  } finally {
    layout.dispose();
  }
});

test("a scroll container reserves its scrollbar's gutter only while it overflows", () => {
  const rows = Array.from({ length: 10 }, (_, index) => new Text(`Row ${String(index)}`));
  const pane = new Box()
    .flexCol()
    .w(200)
    .h(100)
    .border(Color.foreground, 1)
    .scrollY()
    .children(rows);
  const scene = new RetainedScene(new Box().child(pane).snapshot());
  const layout = new SceneLayout();
  try {
    layout.flush(scene, environment);
    // As the DOM's classic gutter: the bar sits between border and padding,
    // and the children are laid out beside it, never under it.
    expect(layout.get(pane.id).scrollbarGutter).toEqual({ right: 16, bottom: 0 });
    expect(layout.get(rows[0].id).rect.width).toBe(200 - 2 - 16);
    expect(layout.get(pane.id).contentRect.width).toBe(200 - 2 - 16);
    // Content that fits keeps the whole width.
    scene.apply(
      rows.slice(3).map((row) => ({ type: "layout", id: row.id, changes: { hidden: true } })),
    );
    layout.flush(scene, environment);
    expect(layout.get(pane.id).scrollbarGutter).toBeUndefined();
    expect(layout.get(rows[0].id).rect.width).toBe(200 - 2);
  } finally {
    layout.dispose();
  }
});

test("a note laid over a padded scroll pane makes nothing to scroll to", () => {
  const row = new Box().w(50).h(20);
  // As the DOM: a pane's end padding comes after what flows, not after what is
  // placed over it.
  const pane = new Box()
    .relative()
    .w(200)
    .h(100)
    .padding(10)
    .scroll()
    .children([new EmptyState("Nothing here.", { overlay: true }), row]);
  const scene = new RetainedScene(new Box().child(pane).snapshot());
  const layout = new SceneLayout();
  const size = (height: number) => {
    scene.apply([
      { type: "layout", id: row.id, changes: { height: { value: height, unit: "px" } } },
    ]);
    layout.flush(scene, environment);
  };
  try {
    layout.flush(scene, environment);
    expect(layout.get(pane.id).scrollbarGutter).toBeUndefined();
    // A row that ends in the pane's own end padding still scrolls past it.
    size(85);
    expect(layout.get(pane.id).scrollbarGutter).toEqual({ right: 16, bottom: 0 });
  } finally {
    layout.dispose();
  }
});

test("a code editor takes bars from its document's extent, whatever its own overflow", () => {
  // Spin's editor clips (`overflow: hidden`), and an editor has no children
  // to measure: its bars follow the document size the renderer reports.
  const editor = new CodeEditor().w(200).h(100).clip();
  const scene = new RetainedScene(new Box().child(editor).snapshot());
  const layout = new SceneLayout();
  const flush = (extent?: { width: number; height: number }) => {
    layout.flush(scene, { ...environment, scrollExtent: () => extent });
  };
  try {
    // Not drawn yet: nothing to scroll.
    flush();
    expect(layout.get(editor.id).scrollbarGutter).toBeUndefined();
    flush({ width: 150, height: 60 });
    expect(layout.get(editor.id).scrollbarGutter).toBeUndefined();
    flush({ width: 150, height: 400 });
    expect(layout.get(editor.id).scrollbarGutter).toEqual({ right: 16, bottom: 0 });
    flush({ width: 600, height: 60 });
    expect(layout.get(editor.id).scrollbarGutter).toEqual({ right: 0, bottom: 16 });
    flush({ width: 600, height: 400 });
    expect(layout.get(editor.id).scrollbarGutter).toEqual({ right: 16, bottom: 16 });
    expect(layout.get(editor.id).contentRect.width).toBe(200 - 16);
    expect(layout.get(editor.id).contentRect.height).toBe(100 - 16);
  } finally {
    layout.dispose();
  }
});

test("thin and hidden scrollbars reserve their own gutter", () => {
  const make = () => {
    const row = new Box().h(300).flexNone();
    return { row, pane: new Box().flexCol().w(200).h(100).scrollY().child(row) };
  };
  const thin = make();
  const scoped = make();
  const hidden = make();
  thin.pane.thinScrollbar();
  hidden.pane.hideScrollbar();
  const root = new Box().children([
    thin.pane,
    new Box().thinScrollbarScope().child(scoped.pane),
    hidden.pane,
  ]);
  const scene = new RetainedScene(root.snapshot());
  const layout = new SceneLayout();
  try {
    layout.flush(scene, environment);
    expect(layout.get(thin.row.id).rect.width).toBe(190);
    expect(layout.get(scoped.row.id).rect.width).toBe(190);
    expect(layout.get(hidden.row.id).rect.width).toBe(200);
    // A pane too short for two buttons and a thumb shows no bar, and keeps
    // its width rather than giving it to a gutter with nothing in it.
    scene.apply([{ type: "layout", id: thin.pane.id, changes: { height: px(20) } }]);
    layout.flush(scene, environment);
    expect(layout.get(thin.pane.id).scrollbarGutter).toBeUndefined();
    expect(layout.get(thin.row.id).rect.width).toBe(200);
  } finally {
    layout.dispose();
  }
});

test("a content-box scroll container gives its gutter out of its content box", () => {
  const rows = Array.from({ length: 10 }, (_, index) => new Text(`Row ${String(index)}`));
  const pane = new Box().flexCol().boxContent().w(200).maxH(100).p(4).scrollY().children(rows);
  const scene = new RetainedScene(new Box().child(pane).snapshot());
  const layout = new SceneLayout();
  try {
    layout.flush(scene, environment);
    // As in CSS: the box keeps its size and the bar narrows the content.
    expect(layout.get(pane.id).scrollbarGutter).toEqual({ right: 16, bottom: 0 });
    expect(layout.get(pane.id).rect.width).toBe(200 + 8);
    expect(layout.get(pane.id).rect.height).toBe(100 + 8);
    expect(layout.get(rows[0].id).rect.width).toBe(200 - 16);
  } finally {
    layout.dispose();
  }
});

test("a preview state reaches the resolved paint through scene layout", () => {
  const tinted = new Button("Tinted").background({ token: "accent", opacity: 0.07 });
  const root = new Box().flexCol().children([tinted]);
  const scene = new RetainedScene(root.snapshot());
  const layout = new SceneLayout();
  try {
    layout.flush(scene, environment);
    expect(layout.get(tinted.id).paint.overlay).toBeUndefined();
    scene.apply([{ type: "paint", id: tinted.id, changes: { previewState: "hover" } }]);
    layout.flush(scene, environment);
    expect(layout.get(tinted.id).paint.overlay).toEqual({ token: "accent", opacity: 0.12 });
    scene.apply([{ type: "paint", id: tinted.id, changes: { previewState: undefined } }]);
    layout.flush(scene, environment);
    expect(layout.get(tinted.id).paint.overlay).toBeUndefined();
  } finally {
    layout.dispose();
  }
});
