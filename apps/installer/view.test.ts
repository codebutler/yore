import { afterEach, expect, test } from "bun:test";
import type { KeyInput } from "../../sdk/platform/keyboard.ts";
import { Tree, Window } from "../../sdk/gui/toolkit.ts";
import type { WidgetNode } from "../../sdk/gui/widget-kernel.ts";
import { windowSystem } from "../../sdk/gui/internal/window-system.ts";
import { recordingEnvironment } from "../../sdk/gui/test-environment.ts";
import { required } from "../../sdk/std/testing/required.ts";
import { buildInstallerView } from "./view.ts";

const cleanups: (() => void)[] = [];
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()?.();
});

const enter = (extra: Partial<KeyInput> = {}): KeyInput => ({
  kind: "down",
  key: "Enter",
  code: "Enter",
  keyCode: 0,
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
  ...extra,
});

function setup() {
  const host = recordingEnvironment();
  const window = new Window();
  host.environment.mount(window);
  const view = buildInstallerView(window);
  windowSystem(window).reveal(false);
  window.visible(true).activate();
  window.flush();
  cleanups.push(() => {
    view.dispose();
    window.dispose();
    host.environment.dispose();
  });
  return { window, view: view.handle, inputs: host.renderer.mounts[0].inputs };
}

/** What the page's footer answered, or "" while it still waits. */
async function answered(choice: Promise<string>): Promise<string> {
  return Promise.race([choice, new Promise<string>((done) => setTimeout(done, 5, ""))]);
}

function findTree(node: WidgetNode): Tree | null {
  if (node instanceof Tree) return node;
  for (const child of node.childNodes) {
    const found = findTree(child);
    if (found) return found;
  }
  return null;
}

const MAP = { cancel: "cancel", next: "next" };

test("Enter presses Next, Install or Finish", async () => {
  const { view, inputs } = setup();
  view.showBanner("welcome", "Welcome", "");
  view.setFooter({ back: { enabled: false }, next: { enabled: true }, cancel: { enabled: true } });
  const choice = view.awaitClick(MAP);
  inputs.key(enter({ repeat: true }));
  expect(await answered(choice)).toBe("");
  inputs.key(enter());
  expect(await answered(choice)).toBe("next");
});

test("Enter on a component's row presses Install", async () => {
  const { window, view, inputs } = setup();
  view.showComponents("Choose Components", "", {
    appTitle: "Maps",
    components: [
      { pkgId: "base", title: "Base", optional: true, state: "missing", totalBytes: 1 },
      { pkgId: "more", title: "More", optional: true, state: "missing", totalBytes: 1 },
    ],
  });
  view.setFooter({ next: { enabled: true, label: "Install" }, cancel: { enabled: true } });
  const choice = view.awaitClick(MAP);
  const tree = required(findTree(window), "components tree");
  const before = view.checkedComponents();
  inputs.observeFocus({ id: tree.id, focused: true });
  inputs.key(enter());
  expect(await answered(choice)).toBe("next");
  expect(view.checkedComponents()).toEqual(before);
});

test("Enter does nothing while a download runs", async () => {
  const { view, inputs } = setup();
  view.showProgress("Downloading", "Maps", false);
  view.setFooter({ next: { enabled: false }, cancel: { enabled: true } });
  const choice = view.awaitClick({ cancel: "cancel" });
  inputs.key(enter());
  expect(await answered(choice)).toBe("");
});
