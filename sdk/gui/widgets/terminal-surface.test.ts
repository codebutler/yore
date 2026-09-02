import { expect, test } from "bun:test";
import { RecordingRenderer } from "../widget-kernel.ts";
import { TerminalSurface } from "./terminal-surface.ts";

const options = {
  fontFamily: "monospace",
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

  surface.mount(renderer, "terminal");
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
    size: { cols: 100, rows: 30 },
  });
  renderer.emit({
    type: "terminal-error",
    id: surface.id,
    message: "renderer failed",
  });

  expect(events).toEqual([
    ["data", [67]],
    ["resize", { cols: 100, rows: 30 }],
    ["ready", { cols: 100, rows: 30 }],
    ["error", "renderer failed"],
  ]);
});

test("TerminalSurface ignores ordinary commands before mount and rejects synchronous fit", () => {
  const surface = new TerminalSurface(options);

  expect(surface.write(new Uint8Array([65]))).toBe(surface);
  expect(surface.focusTerminal()).toBe(surface);
  expect(() => surface.fit()).toThrow("terminal surface is not mounted");
});

test("TerminalSurface ignores stale renderer events after disposal", () => {
  const renderer = new RecordingRenderer();
  const events: unknown[] = [];
  const surface = new TerminalSurface(options).onReady((size) => events.push(size));
  const mounted = surface.mount(renderer, "terminal");
  const tree = renderer.mounts[0];

  surface.dispose();
  mounted.flush();
  renderer.emit({ type: "terminal-ready", id: surface.id, size: { cols: 80, rows: 24 } }, tree);

  expect(events).toEqual([]);
});
