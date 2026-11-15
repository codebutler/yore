import { required as requireFixture } from "../../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { Window } from "../../../gui/toolkit.ts";
import { recordingWindowEnvironment } from "../../../gui/test-environment.ts";
import { windowFrameNode } from "../../../gui/internal/window-frame/frame-node.ts";
import type { WidgetNode } from "../../../gui/widget-kernel.ts";
import { onWindowTitlePress } from "./window-title.ts";
import { createDesktopWindowSystem } from "./desktop-window-binding.ts";
import { windowSystem } from "../../../gui/internal/widgets/window.ts";

test("title press listeners share one press without consuming each other", () => {
  const host = recordingWindowEnvironment();
  // The Window opens its Command Palette on the first press; it measures.
  const command = host.renderer.command.bind(host.renderer);
  host.renderer.command = (tree, request) =>
    request.type === "measure"
      ? { type: "rect", rect: { left: 0, top: 0, right: 8, bottom: 8, width: 8, height: 8 } }
      : command(tree, request);
  const win = new Window({ frame: { name: "Document", document: true } });
  const calls: string[] = [];
  const stopRename = onWindowTitlePress(win, (count) => {
    if (count === 2) calls.push("rename");
  });
  onWindowTitlePress(win, (count) => {
    if (count === 1) calls.push("single");
  });
  const find = (node: WidgetNode): WidgetNode | undefined =>
    node.kind === "window-title" ? node : node.childNodes.map(find).find(Boolean);
  const title = requireFixture(
    find(windowFrameNode(win)),
    "window-title.test.ts:28: expected find(windowFrameNode(win))",
  );
  const mounted = host.environment.mount(win);
  win.reveal(false);
  // The window's own tree (the palette a press opens is another).
  const tree = host.renderer.mounts[0];
  const press = (clickCount: number) =>
    host.renderer.emit(
      {
        type: "press",
        id: title.id,
        button: 0,
        clientX: 4,
        clientY: 4,
        clickCount,
        bounds: { left: 0, top: 0, right: 8, bottom: 8, width: 8, height: 8 },
        modifiers: { shift: false, alt: false, ctrl: false, meta: false },
      },
      tree,
    );
  try {
    press(1);
    press(2);
    expect(calls).toEqual(["single", "rename"]);
    stopRename();
    press(2);
    press(1);
    expect(calls).toEqual(["single", "rename", "single"]);
  } finally {
    mounted.dispose();
    host.environment.dispose();
  }
});

test("a sheet shields its parent's title until it closes", () => {
  const host = recordingWindowEnvironment();
  const command = host.renderer.command.bind(host.renderer);
  host.renderer.command = (tree, request) =>
    request.type === "measure"
      ? { type: "rect", rect: { left: 0, top: 0, right: 8, bottom: 8, width: 8, height: 8 } }
      : command(tree, request);
  const system = createDesktopWindowSystem(host.scheduler);
  const parent = new Window({ frame: { name: "Parent", document: true } });
  const sheet = new Window({ frame: { name: "Sheet", document: true } });
  const mounts = [parent, sheet].map((win) => host.environment.mount(win));
  const registrations = [parent, sheet].map((win) => system.register(win));
  const find = (node: WidgetNode): WidgetNode | undefined =>
    node.kind === "window-title" ? node : node.childNodes.map(find).find(Boolean);
  const title = requireFixture(
    find(windowFrameNode(parent)),
    "window-title.test.ts:75: expected find(windowFrameNode(parent))",
  );
  const tree = host.renderer.mounts[0];
  const press = () =>
    host.renderer.emit(
      {
        type: "press",
        id: title.id,
        button: 0,
        clientX: 4,
        clientY: 4,
        clickCount: 1,
        bounds: { left: 0, top: 0, right: 8, bottom: 8, width: 8, height: 8 },
        modifiers: { shift: false, alt: false, ctrl: false, meta: false },
      },
      tree,
    );
  parent.reveal(false);
  sheet.reveal(false);
  const release = system.presentTransient(sheet, parent);
  try {
    press();
    expect(windowSystem(parent).commandPalette()).toBeNull();
    release();
    press();
    expect(windowSystem(parent).commandPalette()).not.toBeNull();
  } finally {
    release();
    for (const registration of registrations) registration.unregister();
    for (const mount of mounts) mount.dispose();
    system.dispose();
    host.environment.dispose();
  }
});
