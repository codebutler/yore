import { required as requiredFixtureValue } from "../../../std/testing/required.ts";
import { widgetKernel } from "../widget-kernel-access.ts";
import { expect, test } from "bun:test";
import { RecordingRenderer, type WidgetNode } from "../../widget-kernel.ts";
import { signal } from "../../../std/signal.ts";
import type { RenderSnapshot, WidgetId } from "../../../platform/renderer/types.ts";
import {
  FRAME_DEFAULTS,
  FRAME_EDGE,
  FRAME_INACTIVE_OPACITY,
} from "../../../platform/renderer/frame-defaults.ts";
import { buildApplicationWindow } from "../window-frame/application-window.ts";
import { WindowTitleChevron } from "../window-frame/title-chevron.ts";
import { Box } from "./box.ts";
import { WindowToolbar } from "./window-toolbar.ts";
import { ToolbarSeparator } from "./toolbar-separator.ts";
import {
  makeWindowFramePreview,
  windowFrameFlags,
  windowFrameInsets,
  type WindowFrameLook,
  type WindowFrameToolbar,
} from "./window-frame-preview.ts";

function setup(initial: WindowFrameLook = { title: "Form1" }) {
  const look = signal<WindowFrameLook>(initial);
  const size = signal({ width: 480, height: 320 });
  const client = new Box();
  const frame = makeWindowFramePreview(client).bindLook(look).bindClientSize(size);
  const renderer = new RecordingRenderer();
  widgetKernel(frame).mount(renderer, "root");
  return { look, size, client, frame, renderer };
}

function kinds(node: WidgetNode): string[] {
  return [node.kind, ...node.childNodes.flatMap(kinds)];
}

function find(node: WidgetNode, kind: string): WidgetNode | undefined {
  if (node.kind === kind) return node;
  for (const child of node.childNodes) {
    const hit = find(child, kind);
    if (hit) return hit;
  }
  return undefined;
}

/** A chrome snapshot with widget ids and handlers stripped, for comparing a
 *  preview's parts against a real window's. */
function shape(snapshot: RenderSnapshot): unknown {
  const { layout, paint, content } = snapshot.state;
  return {
    kind: snapshot.kind,
    layout,
    paint: { ...paint, cursor: undefined, states: undefined, pointerEvents: undefined },
    content,
    children: snapshot.children.map(shape),
  };
}

test("the preview is a picture: no window frame, window body or frame content", () => {
  const { frame } = setup();
  const all = kinds(frame);
  expect(all).not.toContain("application-window");
  expect(all).not.toContain("window-body");
  const hasFrameContent = (snapshot: RenderSnapshot): boolean =>
    snapshot.state.content.windowFrame !== undefined || snapshot.children.some(hasFrameContent);
  expect(hasFrameContent(widgetKernel(frame).snapshot())).toBe(false);
});

test("the frame box wears the renderer's frame defaults and hosts the client", () => {
  const { frame, client, size } = setup();
  expect(widgetKernel(frame).state.paint).toMatchObject(FRAME_DEFAULTS.paint);
  expect(widgetKernel(frame).state.layout).toMatchObject(FRAME_DEFAULTS.layout);
  const [titlebar, host, grip] = frame.childNodes;
  expect(titlebar.kind).toBe("window-titlebar");
  expect(grip.kind).toBe("window-resize");
  expect(host.childNodes[0]).toBe(client);
  expect(widgetKernel(host).state.layout.width).toEqual({ unit: "px", value: 480 });
  expect(widgetKernel(host).state.layout.height).toEqual({ unit: "px", value: 320 });
  size.set({ width: 200, height: 100 });
  expect(widgetKernel(host).state.layout.width).toEqual({ unit: "px", value: 200 });
  // The bottom rule overlays the client's last row, above its content.
  const edge = host.childNodes[1];
  expect(widgetKernel(edge).state.layout.height).toEqual({ unit: "px", value: FRAME_EDGE.width });
  expect(widgetKernel(edge).state.paint.background).toEqual(FRAME_EDGE.color);
});

test("the chrome is the parts a real window builds", () => {
  const { frame } = setup({ title: "Form1" });
  const real = buildApplicationWindow(
    new Box(),
    { name: "Form1", label: "Form1", noActivate: true },
    { publishState() {} },
  );
  const realTitlebar = real.childNodes[0];
  expect(shape(widgetKernel(frame.childNodes[0]).snapshot())).toEqual(
    shape(widgetKernel(realTitlebar).snapshot()),
  );
  const realGrip = real.childNodes[2];
  expect(shape(widgetKernel(frame.childNodes[2]).snapshot())).toEqual(
    shape(widgetKernel(realGrip).snapshot()),
  );
});

test("borders and buttons map to the frame flags a window mounts with", () => {
  expect(windowFrameFlags({})).toEqual({
    noTitlebar: false,
    noResize: false,
    noClose: false,
    noMinimize: false,
    noMaximize: false,
    noCollapse: false,
    utility: false,
  });
  expect(windowFrameFlags({ border: "fixed" })).toMatchObject({
    noResize: true,
    noMaximize: true,
    noMinimize: false,
  });
  expect(windowFrameFlags({ border: "dialog" })).toMatchObject({
    noResize: true,
    noMinimize: true,
    noMaximize: true,
    noCollapse: true,
  });
  expect(windowFrameFlags({ border: "tool" })).toMatchObject({
    utility: true,
    noResize: true,
    noMinimize: true,
    noMaximize: true,
    noCollapse: false,
  });
  expect(windowFrameFlags({ border: "none" })).toMatchObject({
    noTitlebar: true,
    noResize: true,
  });
  expect(windowFrameFlags({ close: false, minimize: false })).toMatchObject({
    noClose: true,
    noMinimize: true,
    noMaximize: false,
  });
});

test("document designation and icon changes track real window chrome without replacing the client", () => {
  const { frame, look, client } = setup();
  for (const documentIcon of ["px-note", "px-file-text", undefined]) {
    look.set({ title: "Form1", document: true, documentIcon });
    const real = buildApplicationWindow(
      new Box(),
      { name: "Form1", label: "Form1", noActivate: true, document: true, documentIcon },
      { publishState() {} },
    );
    expect(shape(widgetKernel(frame.childNodes[0]).snapshot())).toEqual(
      shape(widgetKernel(real.childNodes[0]).snapshot()),
    );
    expect(frame.childNodes[1].childNodes[0]).toBe(client);
    real.dispose();
  }
  look.set({ title: "Form1" });
  const ordinary = buildApplicationWindow(
    new Box(),
    { name: "Form1", label: "Form1", noActivate: true },
    { publishState() {} },
  );
  expect(shape(widgetKernel(frame.childNodes[0]).snapshot())).toEqual(
    shape(widgetKernel(ordinary.childNodes[0]).snapshot()),
  );
  expect(frame.childNodes[1].childNodes[0]).toBe(client);
  ordinary.dispose();
  frame.dispose();
});

test("insets are the real frame's metrics", () => {
  expect(windowFrameInsets({})).toEqual({ left: 1, top: 21, right: 1, bottom: 0 });
  expect(windowFrameInsets({ border: "tool" })).toEqual({ left: 1, top: 15, right: 1, bottom: 0 });
  expect(windowFrameInsets({ border: "none" })).toEqual({ left: 1, top: 1, right: 1, bottom: 0 });
});

test("a caption change retitles in place; a border change rebuilds the chrome", () => {
  const { frame, look, client } = setup();
  const titlebar = frame.childNodes[0];
  const label = requiredFixtureValue(
    find(frame, "window-title-label"),
    'a caption change retitles in place; a border change rebuilds the chrome requires find(frame, "window-title-label")',
  );
  look.set({ title: "Hello" });
  expect(frame.childNodes[0]).toBe(titlebar);
  expect(widgetKernel(label).state.content.windowTitleLabel).toBe("Hello");

  look.set({ title: "Hello", border: "dialog" });
  expect(frame.childNodes[0]).not.toBe(titlebar);
  expect(titlebar.lifecycle).toBe("disposed");
  const controls = kinds(frame.childNodes[0]).filter(
    (k) =>
      k.startsWith("window-") &&
      k !== "window-title" &&
      k !== "window-title-label" &&
      k !== "window-titlebar",
  );
  expect(controls).toEqual(["window-close"]);
  expect(kinds(frame)).not.toContain("window-resize");
  // The client subtree survives every rebuild.
  expect(frame.childNodes[1].childNodes[0]).toBe(client);
  expect(frame.getInsets()).toEqual({ left: 1, top: 21, right: 1, bottom: 0 });

  // A border change reports the new metrics (an artboard makes room).
  const reported: number[] = [];
  frame.onInsetsChange((insets) => reported.push(insets.top));
  look.set({ title: "Hello", border: "none" });
  expect(kinds(frame)).not.toContain("window-titlebar");
  expect(frame.getInsets().top).toBe(1);
  expect(reported).toEqual([1]);
});

test("inactive frames fade and lose the titlebar stripes", () => {
  const { frame, look } = setup();
  expect(widgetKernel(frame.childNodes[0]).state.paint.repeatingLinearGradient).toBeDefined();
  look.set({ title: "Form1", active: false });
  expect(widgetKernel(frame).state.paint.opacity).toBe(FRAME_INACTIVE_OPACITY);
  expect(widgetKernel(frame.childNodes[0]).state.paint.repeatingLinearGradient).toBeUndefined();
  expect(
    widgetKernel(
      requiredFixtureValue(
        find(frame, "window-title"),
        'inactive frames fade and lose the titlebar stripes requires find(frame, "window-title")',
      ),
    ).state.paint.background,
  ).toEqual({
    rgb: [0, 0, 0],
    opacity: 0,
  });
});

test("the chrome is inert: buttons and grip take no pointer, the titlebar reports presses", () => {
  const { frame, renderer } = setup();
  const presses: number[] = [];
  frame.onTitlebarPress((sample) => presses.push(sample.clickCount));
  const titlebar = frame.childNodes[0];
  const close = requiredFixtureValue(
    find(titlebar, "window-close"),
    'the chrome is inert: buttons and grip take no pointer, the titlebar reports presses requires find(titlebar, "window-close")',
  );
  expect(widgetKernel(close).state.paint.pointerEvents).toBe("none");
  expect(widgetKernel(frame.childNodes[2]).state.paint.pointerEvents).toBe("none");
  expect(widgetKernel(titlebar).state.paint.cursor).toBe("default");
  const press = (id: WidgetId) =>
    renderer.emit({
      type: "press",
      id,
      button: 0,
      clientX: 10,
      clientY: 10,
      clickCount: 1,
      bounds: { left: 0, top: 0, right: 100, bottom: 20, width: 100, height: 20 },
      modifiers: { shift: false, alt: false, ctrl: false, meta: false },
    });
  press(
    requiredFixtureValue(
      find(titlebar, "window-title-label"),
      'the chrome is inert: buttons and grip take no pointer, the titlebar reports presses requires find(titlebar, "window-title-label")',
    ).id,
  );
  expect(presses).toEqual([1]);
  // A press inside the client is the client's, not the titlebar's.
  press(frame.childNodes[1].id);
  expect(presses).toEqual([1]);
});

// ── The toolbar slot and the title ────────────────────────────────────────

const TOOLBAR: WindowFrameToolbar = {
  entries: [
    { label: "Open", icon: "folder", kind: "command" },
    { label: "", icon: null, kind: "separator" },
    { label: "Save", icon: "save", kind: "command" },
    { label: "", icon: null, kind: "flexible-space" },
  ],
  labels: "icons",
};

const slotOf = (frame: WidgetNode): WidgetNode | undefined =>
  frame.childNodes.find((child) => child.childNodes[0] instanceof WindowToolbar);

test("a look with toolbar entries draws the inert slot between the titlebar and the client", () => {
  const { frame, look, client } = setup();
  look.set({ title: "Form1", toolbar: TOOLBAR });
  const [titlebar, slot, host] = frame.childNodes;
  expect(titlebar.kind).toBe("window-titlebar");
  expect(slot.childNodes[0]).toBeInstanceOf(WindowToolbar);
  expect(host.childNodes[0]).toBe(client);
  const strip = slot.childNodes[0] as WindowToolbar;
  // The real slot's builder: a button per command, the gaps as themselves.
  const parts = requiredFixtureValue(
    strip.bar(),
    "a look with toolbar entries draws the inert slot between the titlebar and the client requires strip.bar()",
  ).childNodes.map((node) => node.kind);
  expect(parts.filter((kind) => kind === "button")).toHaveLength(2);
  expect(
    requiredFixtureValue(
      strip.bar(),
      "a look with toolbar entries draws the inert slot between the titlebar and the client requires strip.bar()",
    ).childNodes.some((node) => node instanceof ToolbarSeparator),
  ).toBe(true);
  // Nothing in the strip takes the pointer or the focus.
  expect(widgetKernel(strip).state.semantics.inert).toBe(true);
  // The client and the titlebar survive the toolbar coming and going.
  look.set({ title: "Form1" });
  expect(frame.childNodes[0]).toBe(titlebar);
  expect(frame.childNodes[1].childNodes[0]).toBe(client);
});

test("a look with no toolbar commands draws no strip, the rule a real window follows", () => {
  const { frame, look } = setup();
  expect(slotOf(frame)).toBeUndefined();
  look.set({ title: "Form1", toolbar: { entries: [], labels: "icons" } });
  expect(slotOf(frame)).toBeUndefined();
  look.set({
    title: "Form1",
    toolbar: {
      entries: [{ label: "", icon: null, kind: "separator" }],
      labels: "icons-and-text",
    },
  });
  expect(slotOf(frame)).toBeUndefined();
  look.set({ title: "Form1", toolbar: TOOLBAR });
  expect(slotOf(frame)).toBeDefined();
});

test("a toolbar edit updates the same strip in place", () => {
  const { frame, look } = setup({ title: "Form1", toolbar: TOOLBAR });
  const slot = requiredFixtureValue(
    slotOf(frame),
    "a toolbar edit updates the same strip in place requires slotOf(frame)",
  );
  const strip = slot.childNodes[0] as WindowToolbar;
  expect(
    requiredFixtureValue(
      strip.bar(),
      "a toolbar edit updates the same strip in place requires strip.bar()",
    ).childNodes,
  ).toHaveLength(4);
  look.set({
    title: "Form1",
    toolbar: { entries: TOOLBAR.entries.slice(0, 1), labels: "icons-and-text" },
  });
  // The slot and the strip in it are the ones that were there.
  expect(slotOf(frame)).toBe(slot);
  expect(slot.childNodes).toEqual([strip]);
  expect(
    requiredFixtureValue(
      strip.bar(),
      "a toolbar edit updates the same strip in place requires strip.bar()",
    ).childNodes,
  ).toHaveLength(1);
  look.set({ title: "Form1", toolbar: TOOLBAR });
  expect(slot.childNodes[0]).toBe(strip);
  expect(
    requiredFixtureValue(
      strip.bar(),
      "a toolbar edit updates the same strip in place requires strip.bar()",
    ).childNodes,
  ).toHaveLength(4);
});

test("a press on the strip is reported", () => {
  const { frame, renderer } = setup({ title: "Form1", toolbar: TOOLBAR });
  const presses: number[] = [];
  frame.onToolbarPress((sample) => presses.push(sample.clickCount));
  const titlebarPresses: number[] = [];
  frame.onTitlebarPress((sample) => titlebarPresses.push(sample.clickCount));
  renderer.emit({
    type: "press",
    id: requiredFixtureValue(
      slotOf(frame),
      "a press on the strip is reported requires slotOf(frame)",
    ).id,
    button: 0,
    clientX: 5,
    clientY: 5,
    clickCount: 1,
    bounds: { left: 0, top: 0, right: 100, bottom: 20, width: 100, height: 20 },
    modifiers: { shift: false, alt: false, ctrl: false, meta: false },
  });
  expect(presses).toEqual([1]);
  expect(titlebarPresses).toEqual([]);
});

test("the strip's height is part of the frame's metrics once it is laid out", () => {
  const { frame, renderer } = setup();
  const reported: number[] = [];
  frame.onInsetsChange((insets) => reported.push(insets.top));
  const base = frame.getInsets().top;
  const look = frame;
  look.look({ title: "Form1", toolbar: TOOLBAR });
  renderer.emit({
    type: "resize",
    id: requiredFixtureValue(
      slotOf(frame),
      "the strip's height is part of the frame's metrics once it is laid out requires slotOf(frame)",
    ).id,
    width: 480,
    height: 30,
  });
  expect(frame.getInsets().top).toBe(base + 30);
  expect(reported.at(-1)).toBe(base + 30);
  look.look({ title: "Form1" });
  expect(frame.getInsets().top).toBe(base);
  // Shown again, the strip's old height is not the frame's until it is laid out.
  look.look({ title: "Form1", toolbar: TOOLBAR });
  expect(frame.getInsets().top).toBe(base);
  renderer.emit({
    type: "resize",
    id: requiredFixtureValue(
      slotOf(frame),
      "the strip's height is part of the frame's metrics once it is laid out requires slotOf(frame)",
    ).id,
    width: 480,
    height: 24,
  });
  expect(frame.getInsets().top).toBe(base + 24);
});

function chevronsOf(node: WidgetNode): WindowTitleChevron[] {
  return [
    ...(node instanceof WindowTitleChevron ? [node] : []),
    ...node.childNodes.flatMap(chevronsOf),
  ];
}

test("every window's title keeps the palette chevron hidden at rest", () => {
  const looks: WindowFrameLook[] = [
    { title: "A" },
    { title: "B", border: "fixed" },
    { title: "C", border: "dialog" },
    { title: "D", border: "tool" },
    { title: "E", document: true, documentIcon: "px-note" },
  ];
  for (const look of looks) {
    const chevrons = chevronsOf(setup(look).frame);
    expect(chevrons).toHaveLength(1);
    // Out of the title, a document's included: no empty slot at rest.
    expect(widgetKernel(chevrons[0]).snapshot().state.layout.hidden).toBe(true);
  }
});
