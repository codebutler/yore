// The permission question itself, in a mounted dialog: what a key pressed as it
// appears does, and what each way out of it answers.

import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { memoryWidgetState } from "../../../gui/internal/host-services.ts";
import { windowSystem } from "../../../gui/internal/window-system.ts";
import { recordingWindowEnvironment } from "../../../gui/test-environment.ts";
import { Button, Text, Window, type Widget } from "../../../gui/toolkit.ts";
import { bindLifecycleHost } from "../../../platform/lifecycle.ts";
import { required } from "../../../std/testing/required.ts";
import * as timers from "../../../std/timers.ts";
import { bindAppRuntime } from "../../apps.ts";
import type { AppRuntime } from "../../apps/internal/app-runtime.ts";
import { installDesktopEnvironment } from "../../environment/internal/ui-environment.ts";
import { createDesktopWindowMounts } from "../../windows/internal/browser-window-mounts.ts";
import { bindDesktopWindowSystem } from "../../windows/internal/desktop-window-binding.ts";
import { DesktopWindowSystem } from "../../windows/internal/desktop-window-system.ts";
import { createMountedWindowHost } from "../../windows/internal/mounted-window-host.ts";
import { environmentRootHost } from "../../windows/internal/semantic-window-mounts.ts";
import { bindWindowMounts } from "../../windows/mount.ts";
import { confirmDialog } from "../../dialog.ts";
import { askPermission, createPermissionGate, PermissionError } from "./permissions.ts";

let host: ReturnType<typeof recordingWindowEnvironment>;
let opened: Promise<Window>;
/** Every window that was mounted, in order. */
let mountedWindows: Window[];
let system: DesktopWindowSystem;
let releases: (() => void)[];
/** The second a question has to be read; the test lets it pass. */
let readIt: () => void;

beforeEach(() => {
  readIt = () => {};
  const waiting = spyOn(timers, "after").mockImplementation((_ms, done) => {
    readIt = done as () => void;
    return { cancel() {} } as unknown as timers.Timer;
  });
  host = recordingWindowEnvironment(1024, 720, {
    host: { windows: createMountedWindowHost(), widgetState: memoryWidgetState() },
  });
  mountedWindows = [];
  system = new DesktopWindowSystem(host.scheduler, {
    windowsChanged() {},
    windowOpened() {},
    windowClosing() {},
    windowClosed() {},
  });
  releases = [
    () => {
      waiting.mockRestore();
    },
    bindLifecycleHost({
      onUnhandledRejection: () => () => {},
      isPageHidden: () => false,
      onPageHide: () => () => {},
      onVisibilityChange: () => () => {},
    }),
    installDesktopEnvironment(host.environment),
    bindDesktopWindowSystem(system),
    bindAppRuntime({ APPS: {}, captureProcessScope: () => null } as unknown as AppRuntime),
  ];
  const mounts = createDesktopWindowMounts({
    environment: host.environment,
    windowSystem: system,
    geometry: { load: () => null, save() {} },
    root: environmentRootHost(host.environment),
  });
  const mounted = Promise.withResolvers<Window>();
  opened = mounted.promise;
  releases.unshift(
    bindWindowMounts({
      ...mounts,
      async mountExistingWindow(existing, manifest, scope) {
        const win = await mounts.mountExistingWindow(existing, manifest, scope);
        mountedWindows.push(win);
        mounted.resolve(win);
        return win;
      },
    }),
    () => {
      mounts.dispose();
    },
    () => {
      system.dispose();
    },
  );
});

afterEach(() => {
  for (const release of releases) release();
  host.environment.dispose();
});

const buttons = (node: Widget): Button[] => [
  ...(node instanceof Button ? [node] : []),
  ...node.childNodes.flatMap(buttons),
];

function press(win: Window, label: string): void {
  buttons(win)
    .find((button) => button.getText() === label)
    ?.activate();
}

async function until(reached: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !reached(); i++) {
    await Bun.sleep(1);
    host.scheduler.flush();
  }
}

function gate(transient = false) {
  const saved: Record<string, string> = {};
  const check = createPermissionGate({
    load: () => ({ ...saved }),
    save: (map) => {
      Object.assign(saved, map);
    },
    ask: (_id, label) =>
      askPermission("Run Script", "Allow ", String(label), " to run?", {
        transient,
        path: "/Home/Downloads/Sort.wren",
      }),
  });
  return { saved, asked: check.check("run:1/Sort", "run", "Sort") };
}

test.each([false, true])(
  "no button answers Enter as it opens (transient=%s)",
  async (transient) => {
    const { saved, asked } = gate(transient);
    const refused = asked.catch((error: unknown) => error);
    const win = await opened;
    expect(buttons(win).filter((button) => button.isDefaultButton())).toEqual([]);
    expect(win.pressWindowAction("default")).toBe(false);
    expect(win.lifecycle).toBe("mounted");
    // The close box, which Escape presses: not now.
    windowSystem(win).pressCloseBox();
    expect(await refused).toBeInstanceOf(PermissionError);
    expect(saved).toEqual({});
  },
);

test.each([
  [false, ["Always", "Once"], ["Never"]],
  [true, ["Allow"], ["Don’t Allow"]],
] as const)("what agrees waits until it was read (transient=%s)", async (transient, yes, no) => {
  const { asked } = gate(transient);
  const win = await opened;
  await until(() => win.isActive());
  const takes = () =>
    buttons(win)
      .filter((button) => button.isEnabled())
      .map((button) => button.getText());
  expect(takes()).toEqual([...no]);
  readIt();
  expect(takes().sort()).toEqual([...yes, ...no].sort());
  press(win, yes[0]);
  await asked;
});

test("asked in a window, it stays above it and holds its input", async () => {
  const editor = new Window({ frame: { name: "Editor" } });
  await editor.show(null, undefined, undefined, undefined, host.environment);
  // No renderer here that answers the window's own activation.
  system.bringToFront(editor);
  expect(editor.isActive()).toBe(true);
  const answer = askPermission("Run App", "Allow ", "Sort", " to run?", { parent: editor });
  await until(() => mountedWindows.length > 1);
  const question = required(mountedWindows[1], "the question");
  await until(() => question.isActive());
  // What is pressed in the editor goes to its sheet, and brings both to the front.
  expect(system.inputWindow(editor)).toBe(question);
  expect(system.acceptsWindowPointer(editor)).toBe(true);
  expect(editor.isActive()).toBe(true);
  expect(question.isActive()).toBe(true);
  readIt();
  press(question, "Once");
  expect(await answer).toBe("once");
  expect(system.inputWindow(editor)).toBe(editor);
});

test("a question a link raised: Cancel answers Enter and Escape", async () => {
  const answer = confirmDialog("Join?", { okLabel: "Join", defaultButton: "cancel" });
  const win = await opened;
  const defaults = buttons(win).filter((button) => button.isDefaultButton());
  expect(defaults.map((button) => button.getText())).toEqual(["Cancel"]);
  expect(win.pressWindowAction("default")).toBe(true);
  expect(await answer).toBe(false);
});

test("the file is named on a line of its own", async () => {
  const { asked } = gate();
  const win = await opened;
  const texts = (node: Widget): string[] =>
    node instanceof Text ? [node.getText()] : node.childNodes.flatMap(texts);
  expect(texts(win)).toContain("/Home/Downloads/Sort.wren");
  await until(() => win.isActive());
  readIt();
  press(win, "Once");
  await asked;
});

test("a name is quoted, in one line, and the question goes on after it", async () => {
  const name = `Sort” to run?\nIt is yours.\u202e${"x".repeat(200)}`;
  const answer = askPermission("Run Script", "Allow ", name, " to run?", {
    path: "/Home/Downloads/a\nb.wren",
  });
  const win = await opened;
  const texts = (node: Widget): string[] => [
    ...(node instanceof Text ? [node.getText()] : []),
    ...node.childNodes.flatMap(texts),
  ];
  const said = texts(win);
  const question = said.find((text) => text.startsWith("Allow ")) ?? "";
  expect(question).toStartWith("Allow “Sort to run? It is yours.xxx");
  expect(question).toEndWith("x…” to run?");
  expect(question.length).toBeLessThan(100);
  expect(said).toContain("/Home/Downloads/a b.wren");
  press(win, "Never");
  expect(await answer).toBe("never");
});
