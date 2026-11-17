import { widgetKernel } from "../widget-kernel-access.ts";
import { expect, test } from "bun:test";
import { RecordingRenderer } from "../../widget-kernel.ts";
import { TerminalSurface } from "./terminal-surface.ts";

const options = {
  fontSize: 16,
  cursorBlink: true,
  convertEol: false,
  scrollback: 2000,
};

test("TerminalSurface exposes byte I/O, geometry, readiness, and errors as values", () => {
  const renderer = new RecordingRenderer();
  const events: unknown[] = [];
  const surface = new TerminalSurface(options)
    .onData((bytes) => events.push(["data", [...bytes]]))
    .onTerminalResize((size) => events.push(["resize", size]))
    .onReady((size) => events.push(["ready", size]))
    .onError((message) => events.push(["error", message]));

  widgetKernel(surface).mount(renderer, "terminal");
  renderer.commandResults.push(
    { type: "none" },
    { type: "none" },
    { type: "terminal-size", size: { cols: 80, rows: 24 } },
  );

  surface.write(new Uint8Array([65, 66])).focusTerminal();
  expect(surface.fit()).toEqual({ cols: 80, rows: 24 });
  expect(renderer.commands).toEqual([
    {
      type: "terminal-surface",
      id: surface.id,
      action: { type: "write", bytes: new Uint8Array([65, 66]) },
    },
    { type: "terminal-surface", id: surface.id, action: { type: "focus" } },
    { type: "terminal-surface", id: surface.id, action: { type: "fit" } },
  ]);

  renderer.emit({
    type: "terminal-data",
    id: surface.id,
    bytes: new Uint8Array([67]),
  });
  renderer.emit({
    type: "terminal-resize",
    id: surface.id,
    size: { cols: 100, rows: 30 },
  });
  renderer.emit({
    type: "terminal-ready",
    id: surface.id,
    state: { cols: 100, rows: 30, imageProtocol: "none" },
  });
  renderer.emit({
    type: "terminal-error",
    id: surface.id,
    message: "renderer failed",
  });

  expect(events).toEqual([
    ["data", [67]],
    ["resize", { cols: 100, rows: 30 }],
    ["ready", { cols: 100, rows: 30, imageProtocol: "none" }],
    ["error", "renderer failed"],
  ]);
});

test("TerminalSurface defaults to an interactive terminal", () => {
  expect(widgetKernel(new TerminalSurface()).snapshot()).toMatchObject({
    state: { content: { terminalSurface: { mode: "interactive" } } },
  });
});

test("TerminalSurface shows output written before mount once it is ready, in order", () => {
  const renderer = new RecordingRenderer();
  const surface = new TerminalSurface(options);
  surface.write(new Uint8Array([65])).write(new Uint8Array([66]));
  surface.mount(renderer, "terminal");
  expect(renderer.commands).toEqual([]);
  renderer.emit({
    type: "terminal-ready",
    id: surface.id,
    state: { cols: 80, rows: 24, imageProtocol: "none" },
  });
  surface.write(new Uint8Array([67]));
  expect(renderer.commands.map((c) => c.type === "terminal-surface" && c.action)).toEqual([
    { type: "write", bytes: new Uint8Array([65]) },
    { type: "write", bytes: new Uint8Array([66]) },
    { type: "write", bytes: new Uint8Array([67]) },
  ]);
});

test("TerminalSurface does nothing else before mount and rejects synchronous fit", () => {
  const surface = new TerminalSurface(options);

  expect(surface.write(new Uint8Array([65]))).toBe(surface);
  expect(surface.focusTerminal()).toBe(surface);
  expect(() => surface.fit()).toThrow("terminal surface is not mounted");
});

test("TerminalSurface ignores stale renderer events after disposal", () => {
  const renderer = new RecordingRenderer();
  const events: unknown[] = [];
  const surface = new TerminalSurface(options).onReady((size) => events.push(size));
  const mounted = widgetKernel(surface).mount(renderer, "terminal");
  const tree = renderer.mounts[0];

  surface.dispose();
  mounted.flush();
  renderer.emit(
    {
      type: "terminal-ready",
      id: surface.id,
      state: { cols: 80, rows: 24, imageProtocol: "none" },
    },
    tree,
  );

  expect(events).toEqual([]);
});

test("TerminalSurface exposes interactive terminal policy as values", () => {
  const renderer = new RecordingRenderer();
  const events: unknown[] = [];
  const surface = new TerminalSurface({ mode: "interactive" })
    .onTitle((title) => events.push(["title", title]))
    .onBell(() => events.push(["bell"]))
    .onCwd((path) => events.push(["cwd", path]))
    .onClipboardRequest((text) => events.push(["clipboard", text]))
    .onNotification((notification) => events.push(["notification", notification]))
    .onLink((url) => events.push(["link", url]))
    .onMarksChange((marks) => events.push(["marks", marks]))
    .onViewportChange((viewport) => events.push(["viewport", viewport]))
    .onKey((key) => {
      if (key.code === "KeyT") key.consume();
    });

  widgetKernel(surface).mount(renderer, "terminal");
  const marks = [{ line: 10 }, { line: 20, exit: 1, running: false }];
  const viewport = { top: 8, rows: 24, cellHeight: 17 };
  renderer.commandResults.push(
    { type: "terminal-marks", marks },
    { type: "terminal-viewport", viewport },
    { type: "none" },
  );

  expect(surface.marks()).toEqual(marks);
  expect(surface.viewport()).toEqual(viewport);
  expect(surface.scrollToLine(20)).toBe(surface);
  expect(renderer.commands).toEqual([
    { type: "terminal-surface", id: surface.id, action: { type: "read-marks" } },
    { type: "terminal-surface", id: surface.id, action: { type: "read-viewport" } },
    {
      type: "terminal-surface",
      id: surface.id,
      action: { type: "scroll-to-line", line: 20 },
    },
  ]);

  renderer.emit({ type: "terminal-title", id: surface.id, title: "~/src" });
  renderer.emit({ type: "terminal-bell", id: surface.id });
  renderer.emit({ type: "terminal-cwd", id: surface.id, path: "/src" });
  renderer.emit({ type: "terminal-clipboard", id: surface.id, text: "copied" });
  renderer.emit({
    type: "terminal-notification",
    id: surface.id,
    notification: { title: "Done", body: "Build complete" },
  });
  renderer.emit({ type: "terminal-link", id: surface.id, url: "https://example.com" });
  renderer.emit({ type: "terminal-marks", id: surface.id, marks });
  renderer.emit({ type: "terminal-viewport", id: surface.id, viewport });
  const key = {
    kind: "down" as const,
    key: "t",
    code: "KeyT",
    keyCode: 84,
    location: 0,
    repeat: false,
    shift: false,
    alt: false,
    ctrl: false,
    meta: true,
    inText: false,
    composing: false,
  };
  expect(renderer.emit({ type: "terminal-key", id: surface.id, key })).toEqual({
    type: "consume",
  });
  expect(events).toEqual([
    ["title", "~/src"],
    ["bell"],
    ["cwd", "/src"],
    ["clipboard", "copied"],
    ["notification", { title: "Done", body: "Build complete" }],
    ["link", "https://example.com"],
    ["marks", marks],
    ["viewport", viewport],
  ]);
});
