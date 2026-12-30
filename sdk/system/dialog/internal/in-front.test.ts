// A question that something else than the user opened: what agrees takes no press
// until the question has been in front for a second, each time it comes to the front.

import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { memoryWidgetState } from "../../../gui/internal/host-services.ts";
import { windowSystem } from "../../../gui/internal/window-system.ts";
import { recordingWindowEnvironment } from "../../../gui/test-environment.ts";
import {
  Box,
  Button,
  Menu,
  openPopover,
  Select,
  Surface,
  Text,
  type Widget,
  Window,
} from "../../../gui/toolkit.ts";
import { closeAllMenus, openContextMenu } from "../../../gui/menu.ts";
import { widgetKernel } from "../../../gui/internal/widget-kernel-access.ts";
import { Z_LAYERS } from "../../../platform/z-bands.ts";
import { askToAllow } from "./ask-to-allow.ts";
import type { WidgetNode } from "../../../gui/widget-kernel.ts";
import { bindLifecycleHost } from "../../../platform/lifecycle.ts";
import { bindScreenLockHost } from "../../../platform/screen-lock.ts";
import { required } from "../../../std/testing/required.ts";
import * as timers from "../../../std/timers.ts";
import { bindAppRuntime } from "../../apps.ts";
import type { AppRuntime } from "../../apps/internal/app-runtime.ts";
import { emit } from "../../bus.ts";
import { messageDialog } from "../../dialog.ts";
import { installDesktopEnvironment } from "../../environment/internal/ui-environment.ts";
import { createDesktopWindowMounts } from "../../windows/internal/browser-window-mounts.ts";
import { bindDesktopWindowSystem } from "../../windows/internal/desktop-window-binding.ts";
import { DesktopWindowSystem } from "../../windows/internal/desktop-window-system.ts";
import { createMountedWindowHost } from "../../windows/internal/mounted-window-host.ts";
import { TOPIC_WINDOWS_CHANGED } from "../../windows/internal/window-system-events.ts";
import { environmentRootHost } from "../../windows/internal/semantic-window-mounts.ts";
import { bindWindowMounts, mountBuiltWindow } from "../../windows/mount.ts";
import { READ_MS } from "./in-front.ts";
import { customDialog } from "./open-dialog.ts";

let system: DesktopWindowSystem;
let host: ReturnType<typeof recordingWindowEnvironment>;
let releases: (() => void)[];
let mounted: Window[];
let hidden = false;
let pageShown: (hidden: boolean) => void;
let onScreen = true;
let screenChanged: () => void;
let locked = false;
let lockChanged: () => void;
/** The waits that run; the test lets the second pass. */
let waits: { ms: number; done: () => void }[];

beforeEach(() => {
  hidden = false;
  onScreen = true;
  locked = false;
  lockChanged = () => {};
  mounted = [];
  waits = [];
  const waiting = spyOn(timers, "after").mockImplementation((ms, fn) => {
    const wait = { ms, done: fn as () => void };
    waits.push(wait);
    return {
      cancel: () => void (waits = waits.filter((other) => other !== wait)),
    } as unknown as timers.Timer;
  });
  host = recordingWindowEnvironment(1024, 720, {
    host: { windows: createMountedWindowHost(), widgetState: memoryWidgetState() },
  });
  system = new DesktopWindowSystem(host.scheduler, {
    windowsChanged() {
      emit(TOPIC_WINDOWS_CHANGED);
    },
    windowOpened() {},
    windowClosing() {},
    windowClosed() {},
  });
  const mounts = createDesktopWindowMounts({
    environment: host.environment,
    windowSystem: system,
    geometry: { load: () => null, save() {} },
    root: environmentRootHost(host.environment),
  });
  releases = [
    bindLifecycleHost({
      onUnhandledRejection: () => () => {},
      isPageHidden: () => hidden,
      onPageHide: () => () => {},
      onVisibilityChange(changed) {
        pageShown = changed;
        return () => {};
      },
      isOnScreen: () => onScreen,
      onScreenChange(changed) {
        screenChanged = changed;
        return () => {};
      },
    }),
    bindScreenLockHost({
      lock() {},
      locked: () => locked,
      onLockedChange(listener) {
        lockChanged = listener;
        return () => {};
      },
    }),
    installDesktopEnvironment(host.environment),
    bindDesktopWindowSystem(system),
    bindAppRuntime({ APPS: {}, captureProcessScope: () => null } as unknown as AppRuntime),
    () => {
      system.dispose();
    },
    () => {
      mounts.dispose();
    },
    bindWindowMounts({
      ...mounts,
      async mountExistingWindow(existing, manifest, scope) {
        const win = await mounts.mountExistingWindow(existing, manifest, scope);
        mounted.push(win);
        return win;
      },
    }),
    () => {
      waiting.mockRestore();
    },
  ];
});

afterEach(() => {
  for (const release of releases.reverse()) release();
  host.environment.dispose();
});

async function settle(): Promise<void> {
  for (let i = 0; i < 20; i++) {
    await Bun.sleep(1);
    host.scheduler.flush();
  }
}

const buttons = (node: WidgetNode): Button[] => [
  ...(node instanceof Button ? [node] : []),
  ...node.childNodes.flatMap(buttons),
];
const button = (win: Window, label: string) =>
  required(
    buttons(win).find((each) => each.getText() === label),
    label,
  );
const enabled = (win: Window) =>
  buttons(win)
    .filter((each) => each.isEnabled())
    .map((each) => each.getText());
/** The second passes. */
const pass = () => {
  expect(waits.map(({ ms }) => ms)).toEqual([READ_MS]);
  for (const { done } of waits.splice(0)) done();
};

test("what agrees is greyed and takes no press until the question could be read", async () => {
  const answer = messageDialog("Send?", { buttons: ["Cancel", "Send"], agree: ["Send"] });
  let answered = false;
  void answer.then(() => (answered = true));
  await settle();
  const win = required(mounted[0], "the dialog");
  expect(enabled(win)).toEqual(["Cancel"]);
  button(win, "Send").activate();
  await settle();
  expect(answered).toBe(false);
  pass();
  expect(enabled(win).sort()).toEqual(["Cancel", "Send"]);
  button(win, "Send").activate();
  expect(await answer).toBe("Send");
  expect(waits).toEqual([]);
});

test("Cancel answers at once, and the wait ends with the question", async () => {
  const answer = messageDialog("Send?", { buttons: ["Cancel", "Send"], agree: ["Send"] });
  await settle();
  const win = required(mounted[0], "the dialog");
  expect(waits).toHaveLength(1);
  button(win, "Cancel").activate();
  expect(await answer).toBe("Cancel");
  await settle();
  expect(waits).toEqual([]);
});

test("it waits again each time the page comes back to the front", async () => {
  void messageDialog("Send?", { buttons: ["Cancel", "Send"], agree: ["Send"] });
  await settle();
  const win = required(mounted[0], "the dialog");
  pass();
  hidden = true;
  pageShown(true);
  expect(enabled(win)).toEqual(["Cancel"]);
  expect(waits).toEqual([]);
  hidden = false;
  pageShown(false);
  expect(enabled(win)).toEqual(["Cancel"]);
  pass();
  expect(enabled(win)).toHaveLength(2);
});

test("a sheet waits while its window is behind another one", async () => {
  const form = await mountBuiltWindow(
    { app: "a", title: "Form", width: 300, height: 200 },
    new Window(),
  );
  const other = await mountBuiltWindow(
    { app: "b", title: "Other", width: 300, height: 200 },
    new Window(),
  );
  await settle();
  system.activateFromPress(form, 1);
  await settle();
  void messageDialog("Send?", { buttons: ["Cancel", "Send"], agree: ["Send"], parent: form });
  await settle();
  const win = required(mounted.at(-1), "the dialog");
  pass();
  expect(enabled(win)).toHaveLength(2);
  system.activateFromPress(other, 1);
  await settle();
  expect(enabled(win)).toEqual(["Cancel"]);
  system.activateFromPress(form, 1);
  await settle();
  expect(enabled(win)).toEqual(["Cancel"]);
  pass();
  expect(enabled(win)).toHaveLength(2);
});

test("OK may agree too: Enter and accept() do nothing before, and an app's own gate stays", async () => {
  const question = customDialog({ body: new Box(), okLabel: "Allow", agree: ["Allow"] });
  let answered = false;
  void question.result().then(() => (answered = true));
  await settle();
  const win = required(mounted[0], "the dialog");
  question.setPrimaryEnabled(true);
  question.accept();
  win.pressWindowAction("default");
  await settle();
  expect(answered).toBe(false);
  question.setPrimaryEnabled(false);
  pass();
  expect(enabled(win)).toEqual(["Cancel"]);
  question.setPrimaryEnabled(true);
  question.accept();
  expect(await question.result()).toBe(true);
});

test("one that floats waits when it is put away, not for being the active window", async () => {
  const answer = messageDialog("Let in?", {
    buttons: ["Allow", "Deny"],
    agree: ["Allow"],
    modal: false,
  });
  await settle();
  const win = required(mounted[0], "the dialog");
  expect(win.isActive()).toBe(false);
  pass();
  expect(enabled(win)).toHaveLength(2);
  windowSystem(win).applyFrameState({ minimized: true });
  await settle();
  expect(enabled(win)).toEqual(["Deny"]);
  windowSystem(win).applyFrameState({ minimized: false });
  await settle();
  expect(enabled(win)).toEqual(["Deny"]);
  pass();
  button(win, "Deny").activate();
  expect(await answer).toBe("Deny");
});

test("nobody reads it under a locked screen", async () => {
  void messageDialog("Let in?", { buttons: ["Allow", "Deny"], agree: ["Allow"], modal: false });
  await settle();
  const win = required(mounted[0], "the dialog");
  pass();
  expect(enabled(win)).toHaveLength(2);
  locked = true;
  lockChanged();
  expect(enabled(win)).toEqual(["Deny"]);
  expect(waits).toEqual([]);
  locked = false;
  lockChanged();
  expect(enabled(win)).toEqual(["Deny"]);
  pass();
  expect(enabled(win)).toHaveLength(2);
});

test("on a dark screen it waits for the picture, then for the second", async () => {
  onScreen = false;
  void messageDialog("Let in?", { buttons: ["Allow", "Deny"], agree: ["Allow"], modal: false });
  await settle();
  const win = required(mounted[0], "the dialog");
  expect(enabled(win)).toEqual(["Deny"]);
  expect(waits).toEqual([]);
  onScreen = true;
  screenChanged();
  expect(enabled(win)).toEqual(["Deny"]);
  pass();
  expect(enabled(win)).toHaveLength(2);
  // And each time it goes dark.
  onScreen = false;
  screenChanged();
  expect(enabled(win)).toEqual(["Deny"]);
  expect(waits).toEqual([]);
});

const ask = (text: string) =>
  messageDialog(text, { buttons: ["Allow", "Deny"], agree: ["Allow"], modal: false });
const z = (win: Window) => windowSystem(win).authoredGeometry().zIndex ?? 0;

test("a question that opens later neither covers the first nor starts its wait again", async () => {
  const first = ask("Let Ada in?");
  await settle();
  const ada = required(mounted[0], "the first");
  pass();
  const second = ask("Let Bob in?");
  await settle();
  const bob = required(mounted[1], "the second");
  await mountBuiltWindow(
    { app: "a", title: "On Top", width: 300, height: 200, alwaysOnTop: true },
    new Window(),
  );
  await settle();
  expect(system.windows().every((win) => win === ada || z(win) < z(ada))).toBe(true);
  expect(system.windows().filter((win) => z(win) >= z(bob))).toHaveLength(2);
  expect(enabled(ada)).toHaveLength(2);
  expect(enabled(bob)).toEqual(["Deny"]);
  expect(waits).toEqual([]);
  button(ada, "Allow").activate();
  expect(await first).toBe("Allow");
  await settle();
  expect(enabled(bob)).toEqual(["Deny"]);
  pass();
  button(bob, "Allow").activate();
  expect(await second).toBe("Allow");
});

/** The recording host lays nothing out: a popover that asks for its size is
 *  told one from here on. */
function sized(): void {
  const command = host.renderer.command.bind(host.renderer);
  const rect = { left: 0, top: 0, right: 120, bottom: 26, width: 120, height: 26 };
  host.renderer.command = (tree, request) =>
    request.type === "measure" ? { type: "rect", rect } : command(tree, request);
}

test("no popover lies over the question, opened before it or after, however high it asks to be", async () => {
  sized();
  const over = () => [
    openPopover(
      {
        anchor: { left: 10, right: 40, top: 10, bottom: 20 },
        content: new Text("Press Allow"),
        band: "menu",
      },
      host.environment,
    ),
    new Surface().z(1_000_000).open(host.environment),
  ];
  const under = (win: Window, floats: Widget[]) => {
    for (const each of floats) expect(each.getZ() ?? 0).toBeLessThan(z(win));
  };
  for (const modal of [false, true]) {
    const before = over();
    const answer = messageDialog("Let in?", {
      buttons: ["Allow", "Deny"],
      agree: ["Allow"],
      modal,
    });
    await settle();
    const win = required(mounted.at(-1), "the question");
    under(win, before);
    const later = over();
    const high = await mountBuiltWindow(
      { app: "a", title: "High", width: 300, height: 200 },
      new Window(),
    );
    high.setGeometry({ zIndex: 1_000_000 });
    await settle();
    under(win, [...before, ...later]);
    expect(z(high)).toBeLessThan(z(win));
    button(win, "Deny").activate();
    expect(await answer).toBe("Deny");
    for (const each of [...before, ...later]) each.close();
    await settle();
  }
});

test("what a question opened itself lies over it, for as long as it is the one asked", async () => {
  const roots: WidgetNode[] = [];
  const mount = host.environment.mount.bind(host.environment);
  const spy = spyOn(host.environment, "mount").mockImplementation((root, ...rest) => {
    roots.push(root);
    return mount(root, ...rest);
  });
  try {
    const relay = new Select([
      { value: "a", label: "A" },
      { value: "b", label: "B" },
    ]);
    const inside = new Text("Inside");
    const answer = askToAllow({
      title: "Connect",
      body: new Box().children([relay, inside]),
      agree: "Connect",
      refuse: "Not Now",
    });
    await settle();
    const win = required(mounted.at(-1), "the question");
    const layer = (root: WidgetNode) => widgetKernel(root).state.layout.zIndex ?? 0;
    const bounds = { left: 0, top: 0, right: 120, bottom: 26, width: 120, height: 26 };
    const before = roots.length;
    host.renderer.emit({
      type: "press",
      id: relay.id,
      button: 0,
      clientX: 5,
      clientY: 5,
      clickCount: 1,
      bounds,
      modifiers: { shift: false, alt: false, ctrl: false, meta: false },
    });
    await settle();
    expect(layer(required(roots[before], "the open list"))).toBeGreaterThan(z(win));

    // A popover of its own, one of that popover's, and a program's.
    sized();
    const hang = (content: Text, trigger?: Text) =>
      openPopover(
        { anchor: bounds, content, band: "menu", ...(trigger ? { trigger } : {}) },
        host.environment,
      );
    const nested = new Text("Nested");
    const own = [hang(nested, inside), hang(new Text("Deeper"), nested)];
    const programs = hang(new Text("Press Connect"));
    for (const each of own) expect(layer(each)).toBeGreaterThan(z(win));
    expect(layer(programs)).toBeLessThan(z(win));

    // A right-click's menu: over it only when it was opened inside it.
    for (const [opener, over] of [
      [inside, true],
      [undefined, false],
    ] as const) {
      const at = roots.length;
      const menu = new Menu().add(new Menu("Copy"));
      openContextMenu(5, 5, menu, host.environment, opener);
      await settle();
      expect(layer(required(roots[at], "the menu")) > z(win)).toBe(over);
      closeAllMenus(host.environment);
      await settle();
    }

    // Another dialog is in front: nothing of this question's lies over that.
    const form = new Window({ frame: { name: "Form", dialog: "alert" } });
    const shown = form.showDialog(null, null, host.environment);
    await settle();
    for (const each of own) expect(layer(each)).toBeLessThan(Z_LAYERS.asked);
    void form.close();
    await shown;
    await settle();
    for (const each of own) expect(layer(each)).toBeGreaterThan(z(win));

    button(win, "Not Now").activate();
    expect(await answer).toBe(false);
    for (const each of [...own, programs]) {
      expect(layer(each)).toBeLessThan(Z_LAYERS.asked);
      each.close();
    }
    await settle();
  } finally {
    spy.mockRestore();
  }
});

test("a question on a screen modal does not wait for one that the modal keeps from the user", async () => {
  const outside = ask("Let Ada in?");
  await settle();
  const ada = required(mounted[0], "the one that floats");
  pass();
  const form = new Window({ frame: { name: "Form", dialog: "alert" } });
  const shown = form.showDialog(null, null, host.environment);
  await settle();
  // It cannot be pressed now, so it is not read either.
  expect(system.inputWindow(ada)).toBe(form);
  expect(enabled(ada)).toEqual(["Deny"]);
  const inside = messageDialog("Send?", {
    buttons: ["Cancel", "Send"],
    agree: ["Send"],
    parent: form,
  });
  await settle();
  const send = required(mounted.at(-1), "the one on the modal");
  expect(z(send)).toBeGreaterThan(z(ada));
  pass();
  button(send, "Send").activate();
  expect(await inside).toBe("Send");
  void form.close(null);
  await shown;
  await settle();
  expect(enabled(ada)).toEqual(["Deny"]);
  pass();
  button(ada, "Allow").activate();
  expect(await outside).toBe("Allow");
});

test("without the option every button works at once", async () => {
  const answer = messageDialog("Save?", { buttons: ["Save", "Cancel"] });
  await settle();
  const win = required(mounted[0], "the dialog");
  expect(enabled(win)).toHaveLength(2);
  expect(waits).toEqual([]);
  button(win, "Save").activate();
  expect(await answer).toBe("Save");
});
