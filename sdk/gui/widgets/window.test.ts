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
