import { required as requiredFixtureValue } from "../../../std/testing/required.ts";
import { widgetKernel } from "../widget-kernel-access.ts";
import { windowGeometryKey } from "../window-frame/geometry-key.ts";
import { expect, test } from "bun:test";
import type {
  WindowFrameEvent,
  WindowFrameOptions,
  WindowFramePaperAppearance,
} from "../../../platform/renderer/types.ts";
import { recordingEnvironment } from "../../test-environment.ts";
import { RecordingRenderer } from "../../widget-kernel.ts";
import { windowFrameNode } from "../window-frame/frame-node.ts";
import { effect } from "../../../std/signal.ts";
import { Box } from "./box.ts";
import { Button } from "./button.ts";
import { Input } from "./input.ts";
import { Window, windowSystem } from "./window.ts";
import type { KeyStrokeSample } from "./widget.ts";
import { bindInputObservers, type RawInputSample } from "../../../platform/input.ts";
import { windowsKeptOpen } from "../window-presenter.ts";
import { itemAt } from "../../../std/array.ts";

/** The frame realized around a Window's content — what these tests assert on. */
const frameOf = (win: Window) => windowFrameNode(win);

const frame: WindowFrameOptions = {
  name: "notes",
  label: "Notes",
  labelSuffix: " *",
  document: true,
  documentIcon: "file-text",
  width: 640,
  height: 420,
};

const paperAppearance: WindowFramePaperAppearance = {
  colorId: "yellow",
  palette: {
    accent: { rgb: [200, 168, 0], opacity: 1 },
    paper: { rgb: [255, 248, 196], opacity: 1 },
    ink: { rgb: [74, 59, 0], opacity: 1 },
    lineColor: { rgb: [200, 168, 0], opacity: 0.25 },
    thumb: { rgb: [200, 168, 0], opacity: 1 },
  },
};

test("frame state is available only while the frame has a mounted root", () => {
  const renderer = new RecordingRenderer();
  const win = new Window({ frame: { name: "frame-availability" } });
  expect(windowSystem(win).frameMounted()).toBe(false);
  const mounted = widgetKernel(win).mount(renderer, "desktop");
  expect(windowSystem(win).frameMounted()).toBe(true);
  mounted.dispose();
  expect(windowSystem(win).frameMounted()).toBe(false);
});

test("a frame's edge is the frame edge, and none for a phone or self-decorated frame", () => {
  // A maximized frame hangs this much past the working area on every side.
  expect(windowSystem(new Window({ frame: { name: "edge" } })).frameEdge()).toBe(1);
  expect(windowSystem(new Window({ frame: { name: "phone", mobile: true } })).frameEdge()).toBe(0);
  const guest = new Window({ frame: { name: "csd" } });
  const mounted = widgetKernel(guest).mount(new RecordingRenderer(), "desktop");
  guest.appearance({ clientDecorated: true });
  expect(windowSystem(guest).frameEdge()).toBe(0);
  guest.appearance({ clientDecorated: false });
  expect(windowSystem(guest).frameEdge()).toBe(1);
  mounted.dispose();
});

test("Window rejects invalid initial geometry before mounting a renderer", () => {
  expect(() => new Window({ frame: { name: "invalid", width: Number.NaN } })).toThrow("finite");
  expect(
    () => new Window({ frame: { name: "negative-position", left: -20, top: -10 } }),
  ).not.toThrow();
});

test("Window captures paper intent without bypassing inherited-input validation", () => {
  const inherited = Object.assign(Object.create({ paper: "paper" }), {
    name: "inherited-invalid",
  }) as WindowFrameOptions;
  expect(() => new Window({ frame: inherited })).toThrow("paper option must be boolean");

  const options: WindowFrameOptions = { name: "captured", paper: true };
  const root = new Window({ frame: options });
  (options as { paper?: boolean }).paper = false;
  expect(widgetKernel(frameOf(root)).snapshot().state.content.windowFrame?.paper).toBe(true);
});

test("Window rejects invalid body size before issuing a renderer command", () => {
  const renderer = new RecordingRenderer();
  const root = new Window({ frame: { name: "body-size" } });
  const mounted = widgetKernel(root).mount(renderer, "desktop");
  const before = renderer.commands.length;
  expect(() => root.setBodySize(Number.NaN, 80)).toThrow("finite and positive");
  expect(renderer.commands).toHaveLength(before);
  mounted.dispose();
});

test("Window composes exact titlebar, body, and resize semantics", () => {
  const body = new Box().child(new Box());
  const root = new Window({ frame }).child(body);
  const snapshot = widgetKernel(frameOf(root)).snapshot();

  expect(snapshot).toMatchObject({
    kind: "application-window",
    state: {
      content: { windowFrame: frame },
      interactions: { "window-frame": true },
    },
    children: [
      {
        kind: "window-titlebar",
        state: { layout: { mode: "row", height: { unit: "px", value: 20 } } },
      },
      {
        kind: "window-body",
        state: {
          layout: {
            mode: "column",
            grow: 1,
            shrink: 1,
            basis: { unit: "auto" },
            minHeight: { unit: "px", value: 0 },
            position: "relative",
            overflowX: "hidden",
            overflowY: "hidden",
          },
        },
        children: [{ id: body.id, kind: "box" }],
      },
      {
        kind: "window-resize",
        state: {
          layout: {
            position: "absolute",
            width: { unit: "px", value: 10 },
            height: { unit: "px", value: 10 },
          },
        },
      },
    ],
  });
  expect(snapshot.children[0]?.children.map((child) => child.kind)).toEqual([
    "window-close",
    "window-minimize",
    "window-maximize",
    "window-title",
    "window-collapse",
  ]);
  const title = snapshot.children[0]?.children.find((child) => child.kind === "window-title");
  expect(title?.state.layout).toMatchObject({ mode: "row", inline: true, gap: 4 });
  expect(title?.children.map((child) => child.kind)).toEqual([
    "icon",
    "window-title-label",
    "icon",
  ]);
  expect(title?.children[1]).toMatchObject({
    kind: "window-title-label",
    state: { content: { windowTitleLabel: "Notes" } },
  });
  expect(title?.children[2]).toMatchObject({
    kind: "icon",
    state: { content: { icon: "chevron-down" } },
  });
});

test("Window noActivate titlebars use the default cursor", () => {
  const dialog = new Window({ frame: { name: "alert", noActivate: true } });
  const ordinary = new Window({ frame: { name: "notes" } });
  expect(widgetKernel(frameOf(dialog)).snapshot().children[0]?.state.paint).toMatchObject({
    cursor: "default",
  });
  expect(widgetKernel(frameOf(ordinary)).snapshot().children[0]?.state.paint).toMatchObject({
    cursor: "grab",
    states: { pressed: { cursor: "grabbing" } },
  });
});

test("Window noCollapse omits only the shared collapse control", () => {
  const root = new Window({ frame: { name: "run", noCollapse: true } });
  const titlebar = itemAt(widgetKernel(frameOf(root)).snapshot().children, 0);
  expect(titlebar?.kind).toBe("window-titlebar");
  expect(titlebar?.children.map((child) => child.kind)).toEqual([
    "window-close",
    "window-minimize",
    "window-maximize",
    "window-title",
  ]);
  expect(widgetKernel(frameOf(root)).snapshot().state.content.windowFrame?.noCollapse).toBe(true);
});

test("Window paper option selects the closed compact paper chrome", () => {
  const paper = widgetKernel(
    frameOf(new Window({ frame: { name: "paper", paper: true } })),
  ).snapshot();
  const normal = widgetKernel(frameOf(new Window({ frame: { name: "normal" } }))).snapshot();
  expect(paper.state.content.windowFrame?.paper).toBe(true);
  expect(normal.state.content.windowFrame?.paper).toBeUndefined();
  expect(paper.children[0]?.state.layout).toMatchObject({
    height: { unit: "px", value: 14 },
    paddingLeft: 4,
    paddingRight: 4,
  });
  expect(normal.children[0]?.state.layout).toMatchObject({
    height: { unit: "px", value: 20 },
    paddingLeft: 6,
    paddingRight: 6,
  });
  expect(paper.children[0]?.children[0]?.state.layout).toMatchObject({
    width: { unit: "px", value: 8 },
    height: { unit: "px", value: 8 },
  });
  expect(normal.children[0]?.children[0]?.state.layout).toMatchObject({
    width: { unit: "px", value: 11 },
    height: { unit: "px", value: 11 },
  });
});

test("Window group promotion and independent close update shared control visibility", () => {
  const renderer = new RecordingRenderer();
  const root = new Window({ frame: { name: "member", group: "players" } });
  const mounted = widgetKernel(root).mount(renderer, "desktop");
  const visibleControls = () =>
    widgetKernel(frameOf(root))
      .snapshot()
      .children[0].children.filter((child) => !child.state.layout.hidden)
      .map((child) => child.kind);
  const change = (appearance: Parameters<Window["appearance"]>[0]) => {
    renderer.commandResults.push({ type: "window-frame", result: { type: "none" } });
    root.appearance(appearance);
  };
  expect(visibleControls()).not.toContain("window-close");
  change({ independentClose: true });
  expect(visibleControls()).toContain("window-close");
  expect(visibleControls()).not.toContain("window-minimize");
  change({ groupLead: true });
  expect(visibleControls()).toContain("window-minimize");
  expect(visibleControls()).toContain("window-maximize");
  change({ groupLead: false, independentClose: false });
  expect(visibleControls()).not.toContain("window-close");
  change({ group: null });
  expect(visibleControls()).toContain("window-close");
  expect(visibleControls()).toContain("window-minimize");
  mounted.dispose();
  root.dispose();

  const mobile = new Window({ frame: { name: "mobile", group: "players", mobile: true } });
  const mobileMount = widgetKernel(mobile).mount(renderer, "desktop");
  expect(widgetKernel(frameOf(mobile)).snapshot().state.layout.hidden).toBe(true);
  renderer.commandResults.push({ type: "window-frame", result: { type: "none" } });
  mobile.appearance({ groupLead: true });
  expect(widgetKernel(frameOf(mobile)).snapshot().state.layout.hidden).toBe(false);
  mobileMount.dispose();
  mobile.dispose();
});

test("mobile app windows omit titlebars and resize controls", () => {
  const root = new Window({ frame: { name: "mobile", mobile: true, noMaximize: true } });
  const chrome = widgetKernel(frameOf(root)).snapshot().children;
  expect(chrome.some((child) => child.kind === "window-titlebar")).toBe(false);
  expect(chrome.some((child) => child.kind === "window-resize")).toBe(false);
  root.dispose();

  const dialog = new Window({ frame: { name: "mobile-dialog", mobile: true, dialog: "alert" } });
  expect(
    widgetKernel(frameOf(dialog))
      .snapshot()
      .children.some((child) => child.kind === "window-titlebar"),
  ).toBe(true);
  dialog.dispose();
});

test("Window routes typed frame commands and events", () => {
  const renderer = new RecordingRenderer();
  const root = new Window({ frame: { name: "notes", noTitlebar: true, noResize: true } });
  const events: WindowFrameEvent[] = [];
  windowSystem(root).onFrameEvent((event) => events.push(event));
  widgetKernel(root).mount(renderer, "desktop");

  renderer.commandResults.push({ type: "window-frame", result: { type: "none" } });
  renderer.commandResults.push({ type: "window-frame", result: { type: "none" } });
  const width = { unit: "percent" as const, value: 50 };
  root.title("Renamed").setActive(true).setGeometry({ left: 12, width });
  width.value = 90;
  expect(renderer.commands).toEqual([
    {
      type: "window-frame",
      id: windowSystem(root).frameId(),
      command: { type: "set-title", title: "Renamed" },
    },
    {
      type: "window-frame",
      id: windowSystem(root).frameId(),
      command: {
        type: "set-geometry",
        geometry: { left: 12, width: { unit: "percent", value: 50 } },
      },
    },
  ]);

  renderer.commandResults.push({
    type: "window-frame",
    result: {
      type: "authored-geometry",
      geometry: {
        left: 0,
        top: null,
        width: { unit: "percent", value: 50 },
        height: 240,
        zIndex: 0,
      },
    },
  });
  expect(windowSystem(root).authoredGeometry()).toEqual({
    left: 0,
    top: null,
    width: { unit: "percent", value: 50 },
    height: 240,
    zIndex: 0,
  });
  expect(renderer.commands.at(-1)).toEqual({
    type: "window-frame",
    id: windowSystem(root).frameId(),
    command: { type: "read-authored-geometry" },
  });

  const event: WindowFrameEvent = { type: "intent", intent: { type: "activate" } };
  expect(renderer.emit({ type: "window-frame", id: windowSystem(root).frameId(), event })).toEqual({
    type: "ignored",
  });
  expect(events).toEqual([event]);

  const before = renderer.commands.length;
  expect(() => root.setGeometry({ left: 20, width: Number.NaN })).toThrow("finite");
  expect(renderer.commands).toHaveLength(before);
});

test("Window exposes guest chrome and state through semantic commands", () => {
  const renderer = new RecordingRenderer();
  const root = new Window({ frame: { name: "guest", noTitlebar: true, noResize: true } });
  widgetKernel(root).mount(renderer, "desktop");
  renderer.commandResults.push({ type: "window-frame", result: { type: "none" } });
  root.appearance({ clientDecorated: true, independentStack: true, detached: true });
  expect(windowSystem(root).frameState()).toEqual({
    visible: false,
    minimized: false,
    active: false,
    closed: false,
    collapsed: false,
    maximized: false,
    attention: false,
    notResponding: false,
    offDesktop: false,
    taskButtonHidden: false,
    pinned: false,
    unsaved: false,
  });
  root.visible(false);
  expect(
    renderer.commands.map((command) => {
      if (command.type !== "window-frame") throw new Error("Expected window frame command");
      return command.command;
    }),
  ).toEqual([
    {
      type: "set-appearance",
      appearance: { clientDecorated: true, independentStack: true, detached: true },
    },
  ]);
});

test("Window retains an owned paper appearance with explicit reset", () => {
  const renderer = new RecordingRenderer();
  const root = new Window({ frame: { name: "sticky", sticky: true } });
  const mounted = widgetKernel(root).mount(renderer, "desktop");
  const dispose = () => {};
  renderer.commandResults.push({ type: "window-frame", result: { type: "dispose", dispose } });

  const mutableAppearance = {
    ...paperAppearance,
    palette: {
      ...paperAppearance.palette,
      paper: {
        rgb: [...paperAppearance.palette.paper.rgb] as [number, number, number],
        opacity: 1,
      },
    },
  } satisfies WindowFramePaperAppearance;
  root.setGeometryPersistenceKey("filer:folder").setPaperAppearance(mutableAppearance);
  expect(windowGeometryKey(root, "default")).toBe("filer:folder");
  expect(root.paperColorId()).toBe("yellow");
  mutableAppearance.palette.paper.rgb[0] = 1;
  expect(
    widgetKernel(frameOf(root)).snapshot().state.content.windowPaper?.palette.paper.rgb[0],
  ).toBe(255);
  expect(root.isPinned()).toBe(true);
  root.setPinned(false);
  expect(root.onContextMenu(() => {})).toBe(root);
  const replay = new RecordingRenderer();
  mounted.unmount();
  const remounted = widgetKernel(root).mount(replay, "replay");
  expect(windowGeometryKey(root, "default")).toBe("filer:folder");
  root.setGeometryPersistenceKey(null);
  expect(windowGeometryKey(root, "default")).toBeNull();
  expect(replay.mounts[0].root.state.content.windowPaper?.palette.paper.rgb[0]).toBe(255);
  root.setPaperAppearance(undefined);
  expect(root.paperColorId()).toBeNull();

  expect(
    renderer.commands.map((command) => {
      if (command.type !== "window-frame") throw new Error("Expected window frame command");
      return command.command.type;
    }),
  ).toEqual(["on-context-menu"]);
  remounted.dispose();
});

test("Window keeps geometry motion inside the closed frame protocol", async () => {
  const renderer = new RecordingRenderer();
  const root = new Window({ frame: { name: "desktop" } });
  widgetKernel(root).mount(renderer, "desktop");
  const completion = Promise.resolve();
  renderer.commandResults.push({
    type: "window-frame",
    result: { type: "completion", completion },
  });

  expect(root.moveTo(12, 24, 300)).resolves.toBeUndefined();
  await Promise.resolve();
  expect(renderer.commands.at(-1)).toEqual({
    type: "window-frame",
    id: windowSystem(root).frameId(),
    command: { type: "move-to", left: 12, top: 24, durationMs: 300 },
  });
});

test("accepted Window availability gates shared descendant input and preserves collapsed chrome", () => {
  const renderer = new RecordingRenderer();
  let presses = 0;
  const button = widgetKernel(new Button("Run")).onPressEvent(() => presses++);
  const root = new Window({ frame: { name: "availability" } }).child(button);
  const mounted = widgetKernel(root).mount(renderer, "desktop");
  const pointer = (operation: number, phase: "down" | "up") => ({
    type: "button-pointer" as const,
    id: button.id,
    operation,
    phase,
    inside: true,
    sample: {
      pointerId: 1,
      pointerType: "mouse" as const,
      primary: true,
      button: 0,
      buttons: phase === "down" ? 1 : 0,
      clientX: 1,
      clientY: 1,
      bounds: { left: 0, top: 0, right: 2, bottom: 2, width: 2, height: 2 },
      modifiers: { shift: false, alt: false, ctrl: false, meta: false },
    },
  });

  renderer.mounts[0].inputs.button(pointer(1, "down"));
  renderer.mounts[0].inputs.button(pointer(1, "up"));
  expect(presses).toBe(0);
  windowSystem(root).reveal(false);
  renderer.mounts[0].inputs.button(pointer(2, "down"));
  renderer.mounts[0].inputs.button(pointer(2, "up"));
  expect(presses).toBe(1);
  windowSystem(root).applyFrameState({ collapsed: true });
  renderer.mounts[0].inputs.button(pointer(3, "down"));
  renderer.mounts[0].inputs.button(pointer(3, "up"));
  expect(presses).toBe(1);
  mounted.dispose();
});

test("a visibility observer can remount the same Window without a stale lifecycle tail", async () => {
  const first = new RecordingRenderer();
  const second = new RecordingRenderer();
  const button = new Button("Fresh");
  const root = new Window({ frame: { name: "remount" } }).child(button);
  const initial = widgetKernel(root).mount(first, "first");
  windowSystem(root).reveal(false);
  let remounted = false;
  let replacement: ReturnType<Window["mount"]> | null = null;
  const readReplacement = (): ReturnType<Window["mount"]> | null => replacement;
  const stop = effect(() => {
    if (!root.isShowing() && !remounted) {
      remounted = true;
      replacement = widgetKernel(root).mount(second, "second");
    }
  });
  initial.unmount();
  await Promise.resolve();
  expect(remounted).toBe(true);
  expect(root.lifecycle).toBe("mounted");
  expect(button.lifecycle).toBe("mounted");
  expect(windowSystem(root).frameState().visible).toBe(false);
  stop();
  readReplacement()?.dispose();
});

test("hosted leftover Window.frame throws is disposed while activate no-ops", () => {
  const { environment } = recordingEnvironment();
  const root = new Window({ frame: { name: "leftover" } });
  const mounted = environment.mount(root);
  mounted.dispose();
  expect(() => root.frame()).toThrow("is disposed");
  expect(() => root.rect()).toThrow("is disposed");
  expect(() => root.activate()).not.toThrow();
  expect(() => root.visible(false)).not.toThrow();
  expect(() => root.setActive(false)).not.toThrow();
  expect(() => root.setPinned(true)).not.toThrow();
  expect(() => windowSystem(root).reveal(false)).not.toThrow();
  expect(() => windowSystem(root).toggleCollapse()).not.toThrow();
  environment.dispose();
});

test("permanent disposal publishes visible false after coherent teardown", async () => {
  const renderer = new RecordingRenderer();
  const root = new Window({ frame: { name: "dispose-visible" } });
  const mounted = widgetKernel(root).mount(renderer, "desktop");
  windowSystem(root).reveal(false);
  const values: boolean[] = [];
  const stop = effect(() => values.push(root.isShowing()));
  mounted.dispose();
  await Promise.resolve();
  expect(root.lifecycle).toBe("disposed");
  expect(values.at(-1)).toBe(false);
  stop();
});

test("reactive visibility observes Recording host state only after commit", () => {
  const renderer = new RecordingRenderer();
  const root = new Window({ frame: { name: "coherence" } });
  const mounted = widgetKernel(root).mount(renderer, "desktop");
  const observations: Array<{ visible: boolean; hostVisible: boolean | undefined }> = [];
  const stop = effect(() => {
    const visible = root.isShowing();
    observations.push({
      visible,
      hostVisible: renderer.windowFrameProjections.at(-1)?.state.visible,
    });
  });
  root.visible(true);
  root.visible(false);
  expect(observations).toEqual([
    { visible: false, hostVisible: false },
    { visible: true, hostVisible: true },
    { visible: false, hostVisible: false },
  ]);
  stop();
  mounted.dispose();
});

test("hiding cancels a pending same-owner focus request and ignores its late success", () => {
  const renderer = new RecordingRenderer();
  renderer.focusOutcome = "pending";
  const focusStates: boolean[] = [];
  const field = widgetKernel(new Input()).onFocusEvent((event) => focusStates.push(event.focused));
  const root = new Window({ frame: { name: "pending-focus" } }).child(field);
  const mounted = widgetKernel(root).mount(renderer, "desktop");
  windowSystem(root).reveal(false);
  field.focus(true);
  const token = requiredFixtureValue(
    renderer.focusRequests.at(-1),
    "hiding cancels a pending same-owner focus request and ignores its late success requires renderer.focusRequests.at(-1)",
  ).token;
  root.visible(false);
  renderer.mounts[0].inputs.resolveFocus(token, true);
  expect(focusStates).toEqual([]);
  expect(windowSystem(root).frameState().visible).toBe(false);
  mounted.dispose();
});

const turn = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

test("a focus asked for before the window shows lands when it shows", async () => {
  // A dialog's Load focuses its field before the dialog is on screen
  // (Tasks' Add Task, Telnet's Connect).
  const renderer = new RecordingRenderer();
  const field = new Input();
  const root = new Window({ frame: { name: "held-focus" } }).child(field);
  const mounted = widgetKernel(root).mount(renderer, "desktop");
  field.focus();
  await turn();
  expect(renderer.focusRequests).toEqual([]);
  windowSystem(root).reveal(false);
  await turn();
  expect(renderer.focusRequests.map(({ id, focusVisible }) => ({ id, focusVisible }))).toEqual([
    { id: field.id, focusVisible: true },
  ]);
  mounted.dispose();
});

test("a focus asked for while the window is minimized lands when it is restored", async () => {
  const renderer = new RecordingRenderer();
  const field = new Input();
  const root = new Window({ frame: { name: "held-minimized" } }).child(field);
  const mounted = widgetKernel(root).mount(renderer, "desktop");
  windowSystem(root).reveal(false);
  windowSystem(root).applyFrameState({ minimized: true });
  field.focus();
  await turn();
  expect(renderer.focusRequests).toEqual([]);
  windowSystem(root).applyFrameState({ minimized: false });
  await turn();
  expect(renderer.focusRequests.map(({ id }) => id)).toEqual([field.id]);
  mounted.dispose();
});

test("a later focus or blur replaces a focus still waiting for the window", async () => {
  const renderer = new RecordingRenderer();
  const first = new Input();
  const second = new Input();
  const root = new Window({ frame: { name: "held-replaced" } }).child(first).child(second);
  const mounted = widgetKernel(root).mount(renderer, "desktop");
  first.focus();
  second.focus();
  windowSystem(root).reveal(false);
  await turn();
  expect(renderer.focusRequests.map(({ id }) => id)).toEqual([second.id]);

  // A blur of the waiting widget drops it; a blur of another one does not.
  const other = new Input();
  const bystander = new Input();
  const hidden = new Window({ frame: { name: "held-blurred" } }).child(other).child(bystander);
  const hiddenMount = widgetKernel(hidden).mount(renderer, "desktop");
  other.focus();
  other.blur();
  windowSystem(hidden).reveal(false);
  await turn();
  expect(renderer.focusRequests.map(({ id }) => id)).toEqual([second.id]);
  hiddenMount.dispose();

  const kept = new Input();
  const neighbour = new Input();
  const later = new Window({ frame: { name: "held-kept" } }).child(kept).child(neighbour);
  const laterMount = widgetKernel(later).mount(renderer, "desktop");
  kept.focus();
  neighbour.blur();
  windowSystem(later).reveal(false);
  await turn();
  expect(renderer.focusRequests.map(({ id }) => id)).toEqual([second.id, kept.id]);
  laterMount.dispose();
  mounted.dispose();
});

test("a window shown behind another waits to lead before taking the focus", () => {
  const { environment, renderer, scheduler } = recordingEnvironment();
  renderer.focusOutcome = "confirmed";
  const front = new Input();
  const frontWindow = new Window({ frame: { name: "held-front" } }).child(front);
  const behind = new Input();
  const behindWindow = new Window({ frame: { name: "held-behind" } }).child(behind);
  const frontMount = environment.mount(frontWindow);
  const behindMount = environment.mount(behindWindow);
  windowSystem(frontWindow).reveal(false);
  windowSystem(frontWindow).selectInputLead(true);
  front.focus();
  scheduler.flush();
  behind.focus();
  windowSystem(behindWindow).reveal(false);
  scheduler.flush();
  expect(renderer.focusRequests.map(({ id }) => id)).toEqual([front.id]);
  windowSystem(behindWindow).selectInputLead(true);
  scheduler.flush();
  expect(renderer.focusRequests.map(({ id }) => id)).toEqual([front.id, behind.id]);
  behindMount.dispose();
  frontMount.dispose();
  environment.dispose();
});

test("a focus waiting for the window is dropped when the window goes", async () => {
  const renderer = new RecordingRenderer();
  const field = new Input();
  const root = new Window({ frame: { name: "held-disposed" } }).child(field);
  const mounted = widgetKernel(root).mount(renderer, "desktop");
  field.focus();
  mounted.dispose();
  await turn();
  expect(renderer.focusRequests).toEqual([]);
});

test("inactive paper hides title focus without treating a muted resize as hidden", () => {
  const renderer = new RecordingRenderer();
  renderer.focusOutcome = "pending";
  const bodyField = new Input();
  const root = new Window({ frame: { name: "paper-focus", paper: true } }).child(bodyField);
  const title = requiredFixtureValue(
    frameOf(root).childNodes.find((child) => child.kind === "window-titlebar"),
    'inactive paper hides title focus without treating a muted resize as hidden requires frameOf(root).childNodes.find((child) => child.kind === "window-titlebar")',
  );
  const close = requiredFixtureValue(
    title.childNodes.find((child) => child.kind === "window-close"),
    'inactive paper hides title focus without treating a muted resize as hidden requires title.childNodes.find((child) => child.kind === "window-close")',
  );
  const resize = requiredFixtureValue(
    frameOf(root).childNodes.find((child) => child.kind === "window-resize"),
    'inactive paper hides title focus without treating a muted resize as hidden requires frameOf(root).childNodes.find((child) => child.kind === "window-resize")',
  );
  const closeFocus: boolean[] = [];
  const resizeFocus: boolean[] = [];
  const bodyFocus: boolean[] = [];
  widgetKernel(close).onFocusEvent((event) => closeFocus.push(event.focused));
  widgetKernel(resize).onFocusEvent((event) => resizeFocus.push(event.focused));
  widgetKernel(bodyField).onFocusEvent((event) => bodyFocus.push(event.focused));
  const mounted = widgetKernel(root).mount(renderer, "desktop");
  windowSystem(root).applyFrameState({ visible: true, active: true });
  close.focus(true);
  const closeToken = requiredFixtureValue(
    renderer.focusRequests.at(-1),
    "inactive paper hides title focus without treating a muted resize as hidden requires renderer.focusRequests.at(-1)",
  ).token;
  root.setActive(false);
  renderer.mounts[0].inputs.resolveFocus(closeToken, true);
  expect(closeFocus).toEqual([]);

  renderer.focusOutcome = "confirmed";
  root.setActive(true);
  bodyField.focus(true);
  const releasesBefore = renderer.releasedWindowLegacyInput.length;
  root.setActive(false);
  expect(bodyFocus).toEqual([true]);
  expect(renderer.releasedWindowLegacyInput).toHaveLength(releasesBefore);

  root.setActive(true);
  close.focus(true);
  expect(closeFocus).toEqual([true]);
  root.setActive(false);
  expect(closeFocus).toEqual([true, false]);

  resize.focus(true);
  expect(renderer.focusRequests.at(-1)?.token).not.toBe(closeToken);
  expect(resizeFocus).toEqual([true]);
  mounted.dispose();
});

test("a throwing focus-loss callback preserves its error while current cleanup publishes", () => {
  const renderer = new RecordingRenderer();
  renderer.focusOutcome = "confirmed";
  const sentinel = new Error("focus loss sentinel");
  const field = widgetKernel(new Input()).onFocusEvent((event) => {
    if (!event.focused) throw sentinel;
  });
  const root = new Window({ frame: { name: "throwing-focus" } }).child(field);
  const mounted = widgetKernel(root).mount(renderer, "desktop");
  windowSystem(root).reveal(false);
  field.focus(true);
  let thrown: unknown;
  try {
    root.visible(false);
  } catch (error) {
    thrown = error;
  }
  expect(thrown).toBe(sentinel);
  expect(renderer.releasedWindowLegacyInput.at(-1)).toMatchObject({
    id: windowSystem(root).frameId(),
    bodyOnly: false,
  });
  expect(renderer.publishedWindowFrameProjections.at(-1)?.state.visible).toBe(false);
  mounted.dispose();
});

test("failed Window projection rollback still retires the Recording tree", () => {
  class FailedWindowRenderer extends RecordingRenderer {
    override prepareWindowFrameProjection(
      ...args: Parameters<RecordingRenderer["prepareWindowFrameProjection"]>
    ) {
      const prepared = super.prepareWindowFrameProjection(...args);
      return {
        commit: () => {
          prepared.commit();
          throw new Error("projection commit");
        },
        rollback: () => {
          prepared.rollback();
          throw new Error("projection rollback");
        },
        publish: prepared.publish.bind(prepared),
      };
    }
  }
  const renderer = new FailedWindowRenderer();
  const root = new Window({ frame: { name: "failed-projection" } });
  expect(() => widgetKernel(root).mount(renderer, "desktop")).toThrow("projection commit");
  expect(renderer.unmounts).toHaveLength(1);
  expect(root.lifecycle).toBe("detached");
});

test("deferred reveal survives refinements and cancels on accepted availability intent", () => {
  const renderer = new RecordingRenderer();
  const root = new Window({ frame: { name: "deferred-reveal" } });
  const mounted = widgetKernel(root).mount(renderer, "desktop");
  const reveal = windowSystem(root).deferReveal();
  windowSystem(root).applyFrameState({
    maximized: true,
    active: true,
    attention: true,
    pinned: true,
  });
  expect(reveal.current()).toBe(true);
  expect(reveal.reveal(false)).toBe(true);
  expect(windowSystem(root).frameState().visible).toBe(true);
  expect(reveal.current()).toBe(false);

  const hidden = windowSystem(root).deferReveal();
  windowSystem(root).applyFrameState({ visible: false });
  expect(hidden.current()).toBe(false);
  const closed = windowSystem(root).deferReveal();
  windowSystem(root).applyFrameState({ closed: true });
  expect(closed.current()).toBe(false);
  windowSystem(root).applyFrameState({ closed: false });
  const minimized = windowSystem(root).deferReveal();
  windowSystem(root).applyFrameState({ minimized: true });
  expect(minimized.current()).toBe(false);
  mounted.dispose();
});

test("deferred reveal follows async setup timing and rejects replaced mounted lifetimes", async () => {
  const renderer = new RecordingRenderer();
  const root = new Window({ frame: { name: "async-deferred-reveal" } });
  const firstMount = widgetKernel(root).mount(renderer, "first");
  const first = windowSystem(root).deferReveal();
  const newer = windowSystem(root).deferReveal();
  expect(first.current()).toBe(false);
  windowSystem(root).applyFrameState({ maximized: true });
  await Promise.resolve();
  expect(newer.reveal(false)).toBe(true);

  const staleLifetime = windowSystem(root).deferReveal();
  firstMount.unmount();
  const secondMount = widgetKernel(root).mount(renderer, "second");
  expect(staleLifetime.current()).toBe(false);
  const current = windowSystem(root).deferReveal();
  expect(current.current()).toBe(true);
  secondMount.dispose();
  expect(current.current()).toBe(false);
});

test("rolled-back availability projection preserves its deferred reveal", () => {
  class FailNextRenderer extends RecordingRenderer {
    fail = false;
    override prepareWindowFrameProjection(
      ...args: Parameters<RecordingRenderer["prepareWindowFrameProjection"]>
    ) {
      const prepared = super.prepareWindowFrameProjection(...args);
      return {
        commit: () => {
          if (this.fail) {
            this.fail = false;
            throw new Error("availability projection failed");
          }
          prepared.commit();
        },
        rollback: prepared.rollback.bind(prepared),
        publish: prepared.publish.bind(prepared),
      };
    }
  }
  const renderer = new FailNextRenderer();
  const root = new Window({ frame: { name: "deferred-rollback" } });
  const mounted = widgetKernel(root).mount(renderer, "desktop");
  const reveal = windowSystem(root).deferReveal();
  renderer.fail = true;
  expect(() => root.visible(false)).toThrow("availability projection failed");
  expect(reveal.current()).toBe(true);
  expect(reveal.reveal(false)).toBe(true);
  mounted.dispose();
});

test("accepted availability consumes deferred reveal before reentrant observers", () => {
  const renderer = new RecordingRenderer();
  const root = new Window({ frame: { name: "deferred-reentrant" } });
  const mounted = widgetKernel(root).mount(renderer, "desktop");
  windowSystem(root).reveal(false);
  const hidden = windowSystem(root).deferReveal();
  const attempts: boolean[] = [];
  const stopHide = effect(() => {
    if (!root.isShowing()) attempts.push(hidden.reveal(false));
  });
  root.visible(false);
  expect(attempts).toEqual([false]);
  stopHide();

  const showing = windowSystem(root).deferReveal();
  const stopShow = effect(() => {
    if (root.isShowing()) attempts.push(showing.reveal(false));
  });
  expect(showing.reveal(false)).toBe(true);
  expect(attempts.at(-1)).toBe(false);
  stopShow();

  const undefinedWrite = windowSystem(root).deferReveal();
  windowSystem(root).applyFrameState({ visible: undefined, maximized: true });
  expect(undefinedWrite.current()).toBe(true);
  mounted.dispose();
});

test("selected Window shortcut routing follows accepted root availability", () => {
  const renderer = new RecordingRenderer();
  const root = new Window({ frame: { name: "shortcut-availability" } });
  const mounted = widgetKernel(root).mount(renderer, "desktop");
  let shortcuts = 0;
  root.onKey((key) => {
    shortcuts++;
    key.consume();
  });
  windowSystem(root).selectInputLead(true);
  const key = () =>
    renderer.mounts[0].inputs.key({
      kind: "down",
      key: "7",
      code: "Digit7",
      keyCode: 55,
      location: 0,
      repeat: false,
      shift: false,
      alt: false,
      ctrl: false,
      meta: false,
      inText: false,
      composing: false,
      preventDefault() {},
      consume() {},
    });

  expect(key().handled).toBe(false);
  windowSystem(root).reveal(false);
  expect(key().handled).toBe(true);
  windowSystem(root).applyFrameState({ collapsed: true });
  expect(key().handled).toBe(true);
  windowSystem(root).applyFrameState({ minimized: true });
  expect(key().handled).toBe(false);
  windowSystem(root).applyFrameState({ minimized: false, closed: true });
  expect(key().handled).toBe(false);
  windowSystem(root).applyFrameState({ closed: false, offDesktop: true });
  expect(key().handled).toBe(false);
  windowSystem(root).applyFrameState({ offDesktop: false });
  expect(key().handled).toBe(true);
  expect(shortcuts).toBe(3);
  mounted.dispose();
});

test("a click reports whether its pointer press activated the window", () => {
  const renderer = new RecordingRenderer();
  const root = new Window({ frame: { name: "press-activation" } });
  const picture = new Box();
  const activations: boolean[] = [];
  const publicPointerIds: boolean[] = [];
  picture.onClick((sample) => {
    activations.push(sample.activatedWindow);
    publicPointerIds.push("pointerId" in sample);
  });
  root.child(picture);
  const mounted = widgetKernel(root).mount(renderer, "desktop");
  windowSystem(root).reveal(false);
  const press = () =>
    renderer.emit({
      type: "press",
      id: picture.id,
      pointerId: 7,
      button: 0,
      clientX: 20,
      clientY: 20,
      clickCount: 1,
      bounds: { left: 0, top: 0, right: 100, bottom: 100, width: 100, height: 100 },
      modifiers: { shift: false, alt: false, ctrl: false, meta: false },
    });
  windowSystem(root).notePointerActivation(7, true);
  press();
  windowSystem(root).notePointerActivation(7, false);
  press();
  expect(activations).toEqual([true, false]);
  expect(publicPointerIds).toEqual([false, false]);
  mounted.dispose();
});

test("an unclicked pointer activation cannot accumulate behind the latest pointer", () => {
  const renderer = new RecordingRenderer();
  const root = new Window({ frame: { name: "press-activation" } });
  const picture = new Box();
  const activations: boolean[] = [];
  picture.onClick((sample) => {
    activations.push(sample.activatedWindow);
  });
  root.child(picture);
  const mounted = widgetKernel(root).mount(renderer, "desktop");
  windowSystem(root).reveal(false);
  const press = (pointerId: number) =>
    renderer.emit({
      type: "press",
      id: picture.id,
      pointerId,
      button: 0,
      clientX: 20,
      clientY: 20,
      clickCount: 1,
      bounds: { left: 0, top: 0, right: 100, bottom: 100, width: 100, height: 100 },
      modifiers: { shift: false, alt: false, ctrl: false, meta: false },
    });
  windowSystem(root).notePointerActivation(7, true);
  windowSystem(root).notePointerActivation(8, true);
  press(7);
  press(8);
  expect(activations).toEqual([false, true]);
  mounted.dispose();
});

test("Window content generation rebuilds content and clears the key handler without touching the frame", () => {
  const renderer = new RecordingRenderer();
  const root = new Window({ frame });
  widgetKernel(root).mount(renderer, "desktop");
  windowSystem(root).selectInputLead(true);
  windowSystem(root).reveal(false);
  const baseline = widgetKernel(root).snapshot();
  const key = () =>
    renderer.mounts[0].inputs.key({
      kind: "down",
      key: "7",
      code: "Digit7",
      keyCode: 55,
      location: 0,
      repeat: false,
      shift: false,
      alt: false,
      ctrl: false,
      meta: false,
      inText: false,
      composing: false,
      preventDefault() {},
      consume() {},
    });

  const dispose = widgetKernel(root).beginContentGeneration();
  const body = new Box().child(new Button("OK"));
  root
    .flexCol()
    .child(body)
    .onKey((key) => {
      key.consume();
    });
  root.title("Notes — edited");
  expect(key().handled).toBe(true);

  dispose();

  expect(body.lifecycle).toBe("disposed");
  expect(root.lifecycle).toBe("mounted");
  expect(widgetKernel(root).snapshot()).toEqual(baseline);
  expect(key().handled).toBe(false);
  // The frame keeps everything the generation did to it (the title).
  expect(renderer.commands).toContainEqual({
    type: "window-frame",
    id: windowSystem(root).frameId(),
    command: { type: "set-title", title: "Notes — edited" },
  });
  expect(windowSystem(root).frameState().closed).toBe(false);

  // A second generation renders the same tree as the first.
  widgetKernel(root).beginContentGeneration();
  root
    .flexCol()
    .child(new Box().child(new Button("OK")))
    .onKey((key) => {
      key.consume();
    });
  expect(
    widgetKernel(root)
      .snapshot()
      .children.map((c) => c.kind),
  ).toEqual(["box"]);
  expect(key().handled).toBe(true);

  // A nested generation puts back the ENCLOSING generation's key handler,
  // not null: the outer view's shortcuts keep working after an inner
  // generation (a mountView inside toolkitApp's own generation) is disposed.
  const inner = widgetKernel(root).beginContentGeneration();
  root.onKey(() => {});
  expect(key().handled).toBe(false);
  inner();
  expect(key().handled).toBe(true);
});

test("suspended follows minimize, another desktop, and hide — nobody can see the window", () => {
  const renderer = new RecordingRenderer();
  const root = new Window({ frame: { name: "suspended" } });
  const mounted = widgetKernel(root).mount(renderer, "desktop");
  windowSystem(root).reveal(false);
  const values: boolean[] = [];
  const stop = effect(() => values.push(root.isSuspended()));
  expect(values.at(-1)).toBe(false);

  windowSystem(root).applyFrameState({ minimized: true });
  expect(values.at(-1)).toBe(true);
  windowSystem(root).applyFrameState({ minimized: false });
  expect(values.at(-1)).toBe(false);

  windowSystem(root).applyFrameState({ offDesktop: true });
  expect(values.at(-1)).toBe(true);
  windowSystem(root).applyFrameState({ offDesktop: false });
  expect(values.at(-1)).toBe(false);

  windowSystem(root).outOfSight(true);
  expect(values.at(-1)).toBe(true);
  windowSystem(root).outOfSight(false);
  expect(values.at(-1)).toBe(false);

  windowSystem(root).applyFrameState({ closed: true, visible: false });
  expect(values.at(-1)).toBe(true);
  stop();
  mounted.dispose();
});

test("Window routes an exact body size to the frame renderer", () => {
  const renderer = new RecordingRenderer();
  const root = new Window({ frame: { name: "body-size-routing" } });
  const mounted = widgetKernel(root).mount(renderer, "desktop");
  renderer.commands.length = 0;
  root.setBodySize(600, 400);
  expect(renderer.commands).toEqual([
    {
      type: "window-frame",
      id: windowSystem(root).frameId(),
      command: { type: "set-body-size", width: 600, height: 400 },
    },
  ]);
  mounted.dispose();
});

test("sizeToContent grows the frame by the target's measured shortfall", () => {
  const renderer = new RecordingRenderer();
  const root = new Window({ frame: { name: "size-to-content" } });
  const target = new Box();
  root.child(target);
  const mounted = widgetKernel(root).mount(renderer, "desktop");
  renderer.commands.length = 0;
  // Slide's play window: a 654x394 stage inside a 656x444 frame, asked for
  // 640x400 — the second measurement reports the fit, so one step is enough.
  renderer.commandResults.push(
    { type: "rect", rect: { left: 0, top: 0, right: 654, bottom: 394, width: 654, height: 394 } },
    {
      type: "window-frame",
      result: { type: "frame", frame: { left: 10, top: 20, width: 656, height: 444 } },
    },
    { type: "none" },
    {
      type: "window-frame",
      result: { type: "frame", frame: { left: 10, top: 20, width: 642, height: 450 } },
    },
    { type: "rect", rect: { left: 0, top: 0, right: 640, bottom: 400, width: 640, height: 400 } },
  );
  root.sizeToContent(target, 640, 400);
  expect(renderer.commands[0]).toEqual({ type: "measure-layout", id: target.id });
  const geometry = renderer.commands.filter(
    (command) => command.type === "window-frame" && command.command.type === "set-geometry",
  );
  expect(geometry).toEqual([
    {
      type: "window-frame",
      id: windowSystem(root).frameId(),
      command: { type: "set-geometry", geometry: { width: 642, height: 450 } },
    },
  ]);
  mounted.dispose();
});

test("sizeToContent issues nothing when the target already measures exactly", () => {
  const renderer = new RecordingRenderer();
  const root = new Window({ frame: { name: "size-to-content-fitted" } });
  const target = new Box();
  root.child(target);
  const mounted = widgetKernel(root).mount(renderer, "desktop");
  renderer.commands.length = 0;
  renderer.commandResults.push(
    { type: "rect", rect: { left: 0, top: 0, right: 640, bottom: 400, width: 640, height: 400 } },
    {
      type: "window-frame",
      result: { type: "frame", frame: { left: 0, top: 0, width: 642, height: 450 } },
    },
  );
  root.sizeToContent(target, 640, 400);
  expect(
    renderer.commands.some(
      (command) => command.type === "window-frame" && command.command.type === "set-geometry",
    ),
  ).toBe(false);
  mounted.dispose();
});

test("sizeToContent rejects a non-positive target size before measuring", () => {
  const renderer = new RecordingRenderer();
  const root = new Window({ frame: { name: "size-to-content-invalid" } });
  const target = new Box();
  root.child(target);
  const mounted = widgetKernel(root).mount(renderer, "desktop");
  renderer.commands.length = 0;
  expect(() => root.sizeToContent(target, 0, 400)).toThrow("finite and positive");
  expect(renderer.commands).toHaveLength(0);
  mounted.dispose();
});

test("setPinned keeps the taskbar button paired: an unpinned window gets one back", () => {
  // A sticky note mounts pinned and off the taskbar (`sticky` + `noTaskButton`).
  const win = new Window({
    frame: { name: "sticky:1", label: "Welcome", sticky: true, noTaskButton: true },
  });
  const mounted = widgetKernel(win).mount(new RecordingRenderer(), "desktop");
  expect(windowSystem(win).showsInTaskbar()).toBe(false);
  win.setPinned(false);
  expect(win.isPinned()).toBe(false);
  expect(windowSystem(win).showsInTaskbar()).toBe(true);
  win.setPinned(true);
  expect(win.isPinned()).toBe(true);
  expect(windowSystem(win).showsInTaskbar()).toBe(false);
  mounted.dispose();
});

test("onActiveChange hears the window stop and start being the active one", () => {
  const renderer = new RecordingRenderer();
  const root = new Window({ frame: { name: "active-change" } });
  const heard: boolean[] = [];
  root.onActiveChange((active) => heard.push(active));
  const mounted = widgetKernel(root).mount(renderer, "desktop");
  windowSystem(root).applyFrameState({ visible: true, active: true });
  root.setActive(false);
  root.setActive(false);
  root.setActive(true);
  expect(heard).toEqual([true, false, true]);
  expect(root.isActive()).toBe(true);
  mounted.dispose();
});

test("Not Responding semantics follow the live title and recover in shared code", () => {
  const root = new Window({ frame });
  const mounted = widgetKernel(root).mount(new RecordingRenderer(), "desktop");
  try {
    windowSystem(root).applyFrameState({ notResponding: true });
    expect(widgetKernel(frameOf(root)).snapshot().state.semantics).toMatchObject({
      busy: true,
      label: "Notes * (Not Responding)",
    });
    root.title("notes.txt");
    expect(widgetKernel(frameOf(root)).snapshot().state.semantics).toMatchObject({
      busy: true,
      label: "notes.txt * (Not Responding)",
    });
    windowSystem(root).applyFrameState({ notResponding: false });
    expect(widgetKernel(frameOf(root)).snapshot().state.semantics.busy).toBe(false);
    expect(widgetKernel(frameOf(root)).snapshot().state.semantics.label).toBeUndefined();
  } finally {
    mounted.dispose();
  }
});

// ── Window.show(): the window host comes from the environment ──────────────

test("show() presents through the explicit environment's window host", async () => {
  const pendingOperations: Promise<unknown>[] = [];
  const host = recordingEnvironment();
  const win = new Window().title("Mine");
  pendingOperations.push(
    Promise.resolve(win.show(null, undefined, undefined, undefined, host.environment)),
  );
  expect(host.windows.presented.map((p) => [p.window, p.request.title])).toEqual([[win, "Mine"]]);

  await Promise.all(pendingOperations);
});

test("show() with no environment presents through the owner window's host", async () => {
  const pendingOperations: Promise<unknown>[] = [];
  const host = recordingEnvironment();
  const owner = new Window({ frame: { name: "owner" } });
  host.environment.mount(owner);
  const win = new Window().title("Owned");
  pendingOperations.push(Promise.resolve(win.show(owner)));
  expect(host.windows.presented.map((p) => [p.window, p.request.owner])).toEqual([[win, owner]]);

  await Promise.all(pendingOperations);
});

test("the explicit environment wins over the owner's", async () => {
  const pendingOperations: Promise<unknown>[] = [];
  const ownerHost = recordingEnvironment();
  const owner = new Window({ frame: { name: "owner" } });
  ownerHost.environment.mount(owner);
  const host = recordingEnvironment();
  pendingOperations.push(
    Promise.resolve(new Window().show(owner, undefined, undefined, undefined, host.environment)),
  );
  expect(host.windows.presented).toHaveLength(1);
  expect(ownerHost.windows.presented).toHaveLength(0);

  await Promise.all(pendingOperations);
});

test("show() with neither an environment nor a hosted owner throws: no window host", () => {
  expect(() => new Window().show()).toThrow("no window host");
  // A detached owner has no host either.
  expect(() => new Window().show(new Window())).toThrow("no window host");
  // An environment without a window host says so; it never falls back.
  const bare = recordingEnvironment(320, true, { host: null });
  expect(() => new Window().show(null, undefined, undefined, undefined, bare.environment)).toThrow(
    "no window host",
  );
});

test("a show with no window host keeps nothing alive", () => {
  const life = new AbortController();
  expect(() => new Window().show(null, life.signal)).toThrow("no window host");
  expect(windowsKeptOpen(life.signal)).toBe(0);
});

test("a window that releases keys when inactive gives a held key its key-up", () => {
  const host = recordingEnvironment();
  const field = new Box().focusStop();
  const win = new Window({ frame: { name: "game" } }).child(field).releaseKeysWhenInactive();
  const heard: string[] = [];
  field.onKeyStroke((sample) => void heard.push(`${sample.kind}:${sample.code}`));
  host.environment.mount(win);
  windowSystem(win).applyFrameState({ visible: true, active: true });
  const stroke = (kind: "down" | "up", code: string): KeyStrokeSample => ({
    kind,
    key: code,
    code,
    keyCode: 0,
    location: 0,
    repeat: false,
    composing: false,
    inText: false,
    inLocalControl: false,
    shift: false,
    ctrl: false,
    alt: false,
    meta: false,
  });
  try {
    windowSystem(win).deliverKey(stroke("down", "ArrowLeft"), field);
    windowSystem(win).deliverKey(stroke("down", "Space"), field);
    windowSystem(win).deliverKey(stroke("up", "Space"), field);
    // Another window becomes active: the key still down is released here.
    windowSystem(win).applyFrameState({ active: false });
    expect(heard).toEqual(["down:ArrowLeft", "down:Space", "up:Space", "up:ArrowLeft"]);
  } finally {
    host.environment.dispose();
  }
});

test("a window that hears keys while not shown releases them when the page loses focus", () => {
  // A made wallpaper's form: never on the desktop, its keys delivered by its layer.
  let emit!: (sample: RawInputSample) => void;
  const unbind = bindInputObservers({
    onInput(fn) {
      emit = fn;
      return () => {};
    },
    isAppInputCaptured: () => false,
  });
  try {
    const win = new Window({ frame: { name: "layer" } }).releaseKeysWhenInactive();
    const heard: string[] = [];
    win.onKeyStroke((sample) => void heard.push(`${sample.kind}:${sample.code}`));
    const down = {
      kind: "down" as const,
      key: "ArrowUp",
      code: "ArrowUp",
      keyCode: 0,
      location: 0,
      repeat: false,
      composing: false,
      inText: false,
      inLocalControl: false,
      shift: false,
      ctrl: false,
      alt: false,
      meta: false,
    };
    windowSystem(win).deliverKey(down);
    emit({ type: "blur" });
    expect(heard).toEqual(["down:ArrowUp", "up:ArrowUp"]);
    // Off and on again: still one release per held key.
    win.releaseKeysWhenInactive(false).releaseKeysWhenInactive();
    windowSystem(win).deliverKey(down);
    emit({ type: "blur" });
    expect(heard).toEqual(["down:ArrowUp", "up:ArrowUp", "down:ArrowUp", "up:ArrowUp"]);
  } finally {
    unbind();
  }
});

test("a look set before the window is shown reaches its frame once it is", async () => {
  const looks = (renderer: RecordingRenderer) =>
    renderer.commands.flatMap((command) =>
      command.type === "window-frame" && command.command.type === "set-appearance"
        ? [command.command.appearance]
        : [],
    );
  const shown = (after: (win: Window) => void) => {
    const renderer = new RecordingRenderer();
    const win = new Window({ frame: { name: "early-look" } });
    win.appearance({ clientDecorated: true });
    win.appearance({ detached: true });
    expect(renderer.commands).toEqual([]);
    const mounted = widgetKernel(win).mount(renderer, "desktop");
    after(win);
    return { renderer, mounted };
  };
  const early = shown(() => {});
  // Another as it opens takes the waiting one along, and is not undone by it.
  const both = shown((win) => win.appearance({ detached: false }));
  await Promise.resolve();
  expect(looks(early.renderer)).toEqual([{ clientDecorated: true, detached: true }]);
  expect(looks(both.renderer)).toEqual([{ clientDecorated: true, detached: false }]);
  early.mounted.dispose();
  both.mounted.dispose();
});
