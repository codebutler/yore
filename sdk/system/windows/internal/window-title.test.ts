import { expect, test } from "bun:test";
import { Window } from "../../../gui/toolkit.ts";
import { recordingWindowEnvironment } from "../../../gui/test-environment.ts";
import { windowFrameNode } from "../../../gui/internal/window-frame/frame-node.ts";
import type { WidgetNode } from "../../../gui/widget-kernel.ts";
import { onWindowTitlePress } from "./window-title.ts";

test("document menu and rename share one title press without consuming each other", () => {
  const host = recordingWindowEnvironment();
  const win = new Window({ frame: { name: "Document", document: true } });
  const calls: string[] = [];
  const stopRename = onWindowTitlePress(win, (count) => {
    if (count === 2) calls.push("rename");
  });
  onWindowTitlePress(win, (count) => {
    if (count === 1) calls.push("menu");
  });
  const find = (node: WidgetNode): WidgetNode | undefined =>
    node.kind === "window-title" ? node : node.childNodes.map(find).find(Boolean);
  const title = find(windowFrameNode(win))!;
  const mounted = host.environment.mount(win);
  win.reveal(false);
  const press = (clickCount: number) =>
    host.renderer.emit({
      type: "press",
      id: title.id,
      button: 0,
      clientX: 4,
      clientY: 4,
      clickCount,
      bounds: { left: 0, top: 0, right: 8, bottom: 8, width: 8, height: 8 },
      modifiers: { shift: false, alt: false, ctrl: false, meta: false },
    });
  try {
    press(1);
    press(2);
    expect(calls).toEqual(["menu", "rename"]);
    stopRename();
    press(2);
    press(1);
    expect(calls).toEqual(["menu", "rename", "menu"]);
  } finally {
    mounted.dispose();
    host.environment.dispose();
  }
});
