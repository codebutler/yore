import { expect, test } from "bun:test";
import type {
  WindowFrameBooleanSource,
  WindowFrameCommand,
  WindowFrameAppearance,
  WindowFrameEvent,
  WindowFrameOptions,
  WindowFrameRect,
  WindowFramePaperPalette,
} from "./window-frame-contract.ts";

const frame: WindowFrameRect = { left: 10, top: 20, width: 600, height: 420 };

test("window frame options cover the current mount configuration", () => {
  const options: WindowFrameOptions = {
    name: "notes.txt",
    label: "Notes",
    labelSuffix: " / ARCHIVE",
    group: "amp",
    groupLead: true,
    independentClose: true,
    mobileClusterSeparator: "strong",
    minId: "notes-task",
    dockTo: "amp",
    dockSide: "bottom",
    dockAlign: "center",
    dockFitHeight: "column",
    dockFitWidth: false,
    noResize: false,
    resizeY: true,
    noClose: false,
    noMinimize: false,
    noMaximize: false,
    noTitlebar: false,
    dragAnywhere: true,
    noActivate: false,
    noTaskButton: false,
    utility: false,
    compact: true,
    sticky: false,
    alwaysOnTop: false,
    minWidth: "content",
    minHeight: 60,
    aspectBody: "16/9",
    document: true,
    documentIcon: "text",
    skin: "paper",
    mobile: false,
    minimized: false,
    width: frame.width,
    height: frame.height,
    left: frame.left,
    top: frame.top,
  };

  expect(options.dockSide).toBe("bottom");
});

test("frame events and commands are closed, value-only protocols", () => {
  const events: WindowFrameEvent[] = [
    { type: "intent", intent: { type: "activate" } },
    { type: "intent", intent: { type: "snap-menu", anchor: frame } },
    {
      type: "drag-start",
      gesture: { pointer: { x: 30, y: 40 }, frame },
    },
    { type: "drag-move", gesture: { frame, delta: { x: 20, y: 10 } } },
    { type: "drag-end", gesture: { frame } },
    { type: "resize-start", gesture: { frame } },
    { type: "resize-move", gesture: { frame } },
    { type: "resize-end", gesture: { frame } },
    { type: "geometry-settled", frame },
  ];
  const snapEnabled: WindowFrameBooleanSource = () => true;
  const commands: WindowFrameCommand[] = [
    { type: "read-frame" },
    { type: "set-geometry", geometry: { left: 100, width: "50%" } },
    { type: "move-to", left: 120, top: 80, durationMs: 150 },
    { type: "set-body-size", width: 600, height: 400 },
    { type: "set-active", active: true },
    { type: "set-snap-to-grid", source: snapEnabled },
    {
      type: "set-appearance",
      appearance: {
        clientDecorated: true,
        independentStack: true,
        detached: true,
        group: "wine-1",
        groupLead: false,
        icon: "px-wine",
      } satisfies WindowFrameAppearance,
    },
    { type: "set-owner", ownerId: 12 },
    { type: "read-state" },
    { type: "set-visibility", visible: false },
    { type: "set-geometry-persistence-key", key: "filer:folder" },
    { type: "set-paper-color", colorId: "yellow" },
    {
      type: "set-paper-palette",
      palette: {
        accent: "200 168 0",
        paper: "#fff8c4",
        ink: "#4a3b00",
        lineColor: "rgba(200 168 0 / 0.25)",
        thumb: "#c8a800",
      } satisfies WindowFramePaperPalette,
    },
    { type: "read-pinned" },
    { type: "set-pinned", pinned: true },
    { type: "read-paper-color" },
    { type: "detach" },
  ];

  expect(events).toHaveLength(9);
  expect(commands[1]).toEqual({
    type: "set-geometry",
    geometry: { left: 100, width: "50%" },
  });
  expect(commands.at(-1)).toEqual({ type: "detach" });
});
