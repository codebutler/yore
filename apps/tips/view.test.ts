import { expect, spyOn, test } from "bun:test";
import { Button, Checkbox, Window } from "../../sdk/gui/toolkit.ts";
import type { WidgetNode } from "../../sdk/gui/widget-kernel.ts";
import { recordingEnvironment } from "../../sdk/gui/test-environment.ts";
import { required } from "../../sdk/std/testing/required.ts";
import * as store from "./store.ts";
import { buildTipsView } from "./view.ts";

function checkbox(node: WidgetNode): Checkbox | null {
  if (node instanceof Checkbox) return node;
  for (const child of node.childNodes) {
    const result = checkbox(child);
    if (result) return result;
  }
  return null;
}

function closeButton(node: WidgetNode): Button | null {
  if (node instanceof Button && node.getText() === "Close") return node;
  for (const child of node.childNodes) {
    const result = closeButton(child);
    if (result) return result;
  }
  return null;
}

test("the startup checkbox retains pending storage through view disposal", async () => {
  const host = recordingEnvironment();
  const win = new Window();
  host.environment.mount(win);
  let release = (): void => {
    throw new Error("executor missing");
  };
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  const save = spyOn(store, "setStartupEnabled").mockReturnValue(pending);
  const view = buildTipsView(win, { requestClose() {}, tips: ["One."] });
  try {
    const check = required(checkbox(win), "Startup checkbox");
    host.renderer.emit({ type: "change", id: check.id, value: "", checked: true });
    expect(save).toHaveBeenCalledWith(true);
    view.dispose();
    win.dispose();
    const batches = host.renderer.batches.length;
    let settled = false;
    const retirement = host.environment.retirement.settled().then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);
    release();
    await retirement;
    expect(host.renderer.batches).toHaveLength(batches);
  } finally {
    save.mockRestore();
    view.dispose();
    win.dispose();
    host.environment.dispose();
  }
});

test("the Close button preserves the action's original native completion and failure", async () => {
  const host = recordingEnvironment();
  const win = new Window();
  host.environment.mount(win);
  let rejectOperation = (_error: unknown): void => {
    throw new Error("executor missing");
  };
  const operation = new Promise<void>((_resolve, reject) => {
    rejectOperation = reject;
  });
  const view = buildTipsView(win, {
    tips: ["One."],
    requestClose() {
      view.dispose();
      win.dispose();
      return operation;
    },
  });
  const own = spyOn(host.environment.retirement, "own");
  try {
    const button = required(closeButton(win), "Close button");
    host.renderer.emit({
      type: "press",
      id: button.id,
      button: 0,
      clientX: 10,
      clientY: 10,
      clickCount: 1,
      bounds: { left: 0, top: 0, right: 20, bottom: 20, width: 20, height: 20 },
      modifiers: { alt: false, shift: false, ctrl: false, meta: false },
    });
    expect(own).toHaveBeenCalledWith(operation);
    const retirement = host.environment.retirement.settled().then(
      () => ({ kind: "resolved" }),
      (error: unknown) => ({ kind: "rejected", error }),
    );
    const failure = new Error("close failed");
    rejectOperation(failure);
    expect(await retirement).toEqual({ kind: "rejected", error: failure });
  } finally {
    own.mockRestore();
    view.dispose();
    win.dispose();
    host.environment.dispose();
  }
});
