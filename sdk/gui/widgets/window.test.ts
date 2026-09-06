import { expect, test } from "bun:test";
import type { WindowFrameEvent, WindowFrameOptions } from "../../platform/renderer/types.ts";
import { RecordingRenderer } from "../widget-kernel.ts";
import { Box } from "./box.ts";
import { Window } from "./window.ts";

const frame: WindowFrameOptions = {
  name: "notes",
  label: "Notes",
  labelSuffix: " *",
  document: true,
  documentIcon: "file-text",
  width: 640,
  height: 420,
};

test("Window composes exact titlebar, body, and resize semantics", () => {
  const body = new Box().child(new Box());
  const root = new Window({ frame }).child(body);
  const snapshot = root.snapshot();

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
});

test("Window routes typed frame commands and events", () => {
  const renderer = new RecordingRenderer();
  const root = new Window({ frame: { name: "notes", noTitlebar: true, noResize: true } });
  const events: WindowFrameEvent[] = [];
  root.onFrameEvent((event) => events.push(event));
  root.mount(renderer, "desktop");

  renderer.commandResults.push({ type: "window-frame", result: { type: "none" } });
  renderer.commandResults.push({ type: "window-frame", result: { type: "none" } });
  renderer.commandResults.push({ type: "window-frame", result: { type: "none" } });
  root.title("Renamed").setActive(true).setGeometry({ left: 12, width: "50%" });
  expect(renderer.commands).toEqual([
    { type: "window-frame", id: root.id, command: { type: "set-title", title: "Renamed" } },
    { type: "window-frame", id: root.id, command: { type: "set-active", active: true } },
    {
      type: "window-frame",
      id: root.id,
      command: { type: "set-geometry", geometry: { left: 12, width: "50%" } },
    },
  ]);

  const event: WindowFrameEvent = { type: "intent", intent: { type: "activate" } };
  expect(renderer.emit({ type: "window-frame", id: root.id, event })).toEqual({
    type: "ignored",
  });
  expect(events).toEqual([event]);
});

test("Window exposes guest chrome and state through semantic commands", () => {
  const renderer = new RecordingRenderer();
  const root = new Window({ frame: { name: "guest", noTitlebar: true, noResize: true } });
  root.mount(renderer, "desktop");
  renderer.commandResults.push(
    { type: "window-frame", result: { type: "none" } },
    {
      type: "window-frame",
      result: {
        type: "state",
        state: {
          visible: true,
          minimized: false,
          active: true,
          closed: false,
        },
      },
    },
    { type: "window-frame", result: { type: "none" } },
  );
  root.appearance({ clientDecorated: true, independentStack: true, detached: true });
  expect(root.frameState()).toEqual({
    visible: true,
    minimized: false,
    active: true,
    closed: false,
  });
  root.setVisibility(false);
  expect(renderer.commands.map((command) => command.command)).toEqual([
    {
      type: "set-appearance",
      appearance: { clientDecorated: true, independentStack: true, detached: true },
    },
    { type: "read-state" },
    { type: "set-visibility", visible: false },
  ]);
});

test("Window exposes closed paper, pin, geometry, and input commands", () => {
  const renderer = new RecordingRenderer();
  const root = new Window({ frame: { name: "sticky", sticky: true } });
  root.mount(renderer, "desktop");
  const dispose = () => {};
  renderer.commandResults.push(
    { type: "window-frame", result: { type: "none" } },
    { type: "window-frame", result: { type: "none" } },
    { type: "window-frame", result: { type: "paper-color", colorId: "yellow" } },
    { type: "window-frame", result: { type: "none" } },
    { type: "window-frame", result: { type: "pinned", pinned: true } },
    { type: "window-frame", result: { type: "none" } },
    { type: "window-frame", result: { type: "dispose", dispose } },
  );

  root.setGeometryPersistenceKey("filer:folder").setPaperColor("yellow").paperColorId();
  root.setPaperPalette({
    accent: "200 168 0",
    paper: "#fff8c4",
    ink: "#4a3b00",
    lineColor: "rgba(200 168 0 / 0.25)",
    thumb: "#c8a800",
  });
  expect(root.isPinned()).toBe(true);
  root.setPinned(false);
  expect(root.onContextMenu(() => {})).toBe(dispose);

  expect(renderer.commands.map((command) => command.command.type)).toEqual([
    "set-geometry-persistence-key",
    "set-paper-color",
    "read-paper-color",
    "set-paper-palette",
    "read-pinned",
    "set-pinned",
    "on-context-menu",
  ]);
});

test("Window keeps geometry motion inside the closed frame protocol", async () => {
  const renderer = new RecordingRenderer();
  const root = new Window({ frame: { name: "desktop" } });
  root.mount(renderer, "desktop");
  const completion = Promise.resolve();
  renderer.commandResults.push({
    type: "window-frame",
    result: { type: "completion", completion },
  });

  await expect(root.moveTo(12, 24, 300)).resolves.toBeUndefined();
  expect(renderer.commands.at(-1)).toEqual({
    type: "window-frame",
    id: root.id,
    command: { type: "move-to", left: 12, top: 24, durationMs: 300 },
  });
});
