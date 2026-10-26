import { expect, test } from "bun:test";
import { RecordingRenderer, type WidgetNode } from "../../widget-kernel.ts";
import { signal } from "../../../std/signal.ts";
import type { RenderSnapshot, WidgetId } from "../../../platform/renderer/types.ts";
import {
  FRAME_DEFAULTS,
  FRAME_EDGE,
  FRAME_INACTIVE_OPACITY,
} from "../../../platform/renderer/frame-defaults.ts";
import { buildApplicationWindow as buildFrame } from "../window-frame/application-window.ts";
import { WindowTitleChevron } from "../window-frame/title-chevron.ts";
import { Box } from "./box.ts";
import {
  makeWindowFramePreview,
  windowFrameFlags,
  windowFrameInsets,
  type WindowFrameLook,
} from "./window-frame-preview.ts";

function setup(initial: WindowFrameLook = { title: "Form1" }) {
  const look = signal<WindowFrameLook>(initial);
  const size = signal({ width: 480, height: 320 });
  const client = new Box();
  const frame = makeWindowFramePreview(client).bindLook(look).bindClientSize(size);
  const renderer = new RecordingRenderer();
  frame.mount(renderer, "root");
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

// The real chrome as an active window shows it: its chevron shown (the
// Window drives it; a preview is a picture of an active window by default).
function buildApplicationWindow(
  ...args: Parameters<typeof buildFrame>
): ReturnType<typeof buildFrame> {
  const frame = buildFrame(...args);
  const pending: WidgetNode[] = [frame];
  while (pending.length) {
    const node = pending.pop()!;
    if (node instanceof WindowTitleChevron) node.shown(true);
    pending.push(...node.childNodes);
  }
  return frame;
}

test("the preview is a picture: no window frame, window body or frame content", () => {
  const { frame } = setup();
  const all = kinds(frame);
  expect(all).not.toContain("application-window");
  expect(all).not.toContain("window-body");
  const hasFrameContent = (snapshot: RenderSnapshot): boolean =>
    snapshot.state.content.windowFrame !== undefined || snapshot.children.some(hasFrameContent);
  expect(hasFrameContent(frame.snapshot())).toBe(false);
});

test("the frame box wears the renderer's frame defaults and hosts the client", () => {
  const { frame, client, size } = setup();
  expect(frame.state.paint).toMatchObject(FRAME_DEFAULTS.paint);
  expect(frame.state.layout).toMatchObject(FRAME_DEFAULTS.layout);
  const [titlebar, host, grip] = frame.childNodes;
  expect(titlebar.kind).toBe("window-titlebar");
  expect(grip.kind).toBe("window-resize");
  expect(host.childNodes[0]).toBe(client);
  expect(host.state.layout.width).toEqual({ unit: "px", value: 480 });
  expect(host.state.layout.height).toEqual({ unit: "px", value: 320 });
  size.set({ width: 200, height: 100 });
  expect(host.state.layout.width).toEqual({ unit: "px", value: 200 });
  // The bottom rule overlays the client's last row, above its content.
  const edge = host.childNodes[1];
  expect(edge.state.layout.height).toEqual({ unit: "px", value: FRAME_EDGE.width });
  expect(edge.state.paint.background).toEqual(FRAME_EDGE.color);
});

test("the chrome is the parts a real window builds", () => {
  const { frame } = setup({ title: "Form1" });
  const real = buildApplicationWindow(
    new Box(),
    { name: "Form1", label: "Form1", noActivate: true },
    { publishState() {} },
  );
  const realTitlebar = real.childNodes[0];
  expect(shape(frame.childNodes[0].snapshot())).toEqual(shape(realTitlebar.snapshot()));
  const realGrip = real.childNodes[2];
  expect(shape(frame.childNodes[2].snapshot())).toEqual(shape(realGrip.snapshot()));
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
    expect(shape(frame.childNodes[0].snapshot())).toEqual(shape(real.childNodes[0].snapshot()));
    expect(frame.childNodes[1].childNodes[0]).toBe(client);
    real.dispose();
  }
  look.set({ title: "Form1" });
  const ordinary = buildApplicationWindow(
    new Box(),
    { name: "Form1", label: "Form1", noActivate: true },
    { publishState() {} },
  );
  expect(shape(frame.childNodes[0].snapshot())).toEqual(shape(ordinary.childNodes[0].snapshot()));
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
  const label = find(frame, "window-title-label")!;
  look.set({ title: "Hello" });
  expect(frame.childNodes[0]).toBe(titlebar);
  expect(label.state.content.windowTitleLabel).toBe("Hello");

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
  expect(frame.childNodes[0].state.paint.repeatingLinearGradient).toBeDefined();
  look.set({ title: "Form1", active: false });
  expect(frame.state.paint.opacity).toBe(FRAME_INACTIVE_OPACITY);
  expect(frame.childNodes[0].state.paint.repeatingLinearGradient).toBeUndefined();
  expect(find(frame, "window-title")!.state.paint.background).toEqual({
    rgb: [0, 0, 0],
    opacity: 0,
  });
});

test("the chrome is inert: buttons and grip take no pointer, the titlebar reports presses", () => {
  const { frame, renderer } = setup();
  const presses: number[] = [];
  frame.onTitlebarPress((sample) => presses.push(sample.clickCount));
  const titlebar = frame.childNodes[0];
  const close = find(titlebar, "window-close")!;
  expect(close.state.paint.pointerEvents).toBe("none");
  expect(frame.childNodes[2].state.paint.pointerEvents).toBe("none");
  expect(titlebar.state.paint.cursor).toBe("default");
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
  press(find(titlebar, "window-title-label")!.id);
  expect(presses).toEqual([1]);
  // A press inside the client is the client's, not the titlebar's.
  press(frame.childNodes[1].id);
  expect(presses).toEqual([1]);
});
