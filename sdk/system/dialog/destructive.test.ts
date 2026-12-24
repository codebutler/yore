// A question whose answer destroys something for good: Enter and the first
// focus are the safe button's, and the destructive one still answers when it is
// pressed.

import { afterEach, beforeEach, expect, test } from "bun:test";
import { memoryWidgetState } from "../../gui/internal/host-services.ts";
import { recordingWindowEnvironment } from "../../gui/test-environment.ts";
import { Box, Button, Checkbox, type Window } from "../../gui/toolkit.ts";
import type { WidgetNode } from "../../gui/widget-kernel.ts";
import { required } from "../../std/testing/required.ts";
import { bindAppRuntime } from "../apps.ts";
import type { AppRuntime } from "../apps/internal/app-runtime.ts";
import { confirmDialog, messageDialog } from "../dialog.ts";
import { installDesktopEnvironment } from "../environment/internal/ui-environment.ts";
import { createDesktopWindowMounts } from "../windows/internal/browser-window-mounts.ts";
import { bindDesktopWindowSystem } from "../windows/internal/desktop-window-binding.ts";
import { DesktopWindowSystem } from "../windows/internal/desktop-window-system.ts";
import { createMountedWindowHost } from "../windows/internal/mounted-window-host.ts";
import { environmentRootHost } from "../windows/internal/semantic-window-mounts.ts";
import { bindWindowMounts } from "../windows/mount.ts";
import { customDialog } from "./internal/open-dialog.ts";

let host: ReturnType<typeof recordingWindowEnvironment>;
let releases: (() => void)[];
let mounted: Window[];

beforeEach(() => {
  mounted = [];
  host = recordingWindowEnvironment(1024, 720, {
    host: { windows: createMountedWindowHost(), widgetState: memoryWidgetState() },
  });
  const system = new DesktopWindowSystem(host.scheduler, {
    windowsChanged() {},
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
  ];
});

afterEach(() => {
  for (const release of releases.reverse()) release();
  host.environment.dispose();
});

const inside = (node: WidgetNode): WidgetNode[] => [node, ...node.childNodes.flatMap(inside)];

/** The dialog once it is open: the button Enter presses, and the one that was
 *  given the focus. */
async function opened() {
  for (let i = 0; i < 20; i++) {
    await Bun.sleep(1);
    host.scheduler.flush();
  }
  const win = required(mounted.at(-1), "the dialog");
  const buttons = inside(win).filter((each): each is Button => each instanceof Button);
  const focused = host.renderer.focusRequests.at(-1);
  return {
    win,
    press(label: string) {
      required(
        buttons.find((each) => each.getText() === label),
        label,
      ).activate();
    },
    enter: buttons.filter((each) => each.isDefaultButton()).map((each) => each.getText()),
    focus: buttons.find((each) => each.id === focused?.id)?.getText(),
  };
}

test("an ordinary question is answered by its OK", async () => {
  const answer = confirmDialog("Move it to the Trash?", { okLabel: "Move to Trash" });
  const dialog = await opened();
  expect(dialog.enter).toEqual(["Move to Trash"]);
  expect(dialog.focus).toBe("Move to Trash");
  dialog.win.pressWindowAction("default");
  expect(await answer).toBe(true);
});

test("Enter keeps what a destructive question would delete", async () => {
  const answer = confirmDialog("Delete it?", { okLabel: "Delete", destructive: true });
  const dialog = await opened();
  expect(dialog.enter).toEqual(["Cancel"]);
  expect(dialog.focus).toBe("Cancel");
  dialog.win.pressWindowAction("default");
  expect(await answer).toBe(false);
});

test("its button answers when it is pressed", async () => {
  const answer = confirmDialog("Delete it?", { okLabel: "Delete", destructive: true });
  (await opened()).press("Delete");
  expect(await answer).toBe(true);
});

test("a check box in the question does not take the focus from Cancel", async () => {
  const answer = customDialog({
    title: "Remove User",
    body: new Box().child(new Checkbox("Also delete their files")),
    okLabel: "Remove",
    destructive: true,
  }).result();
  const dialog = await opened();
  expect(dialog.enter).toEqual(["Cancel"]);
  expect(dialog.focus).toBe("Cancel");
  dialog.win.pressWindowAction("default");
  expect(await answer).toBe(false);
});

test("a message's first button that destroys nothing is its default", async () => {
  const answer = messageDialog("Delete which?", {
    buttons: ["Only This One", "All of Them", "Cancel"],
    destructive: ["Only This One", "All of Them"],
  });
  const dialog = await opened();
  expect(dialog.enter).toEqual(["Cancel"]);
  expect(dialog.focus).toBe("Cancel");
  dialog.win.pressWindowAction("default");
  expect(await answer).toBe("Cancel");
});

test("a message with only destructive buttons has no default", async () => {
  const answer = messageDialog("Delete it?", { buttons: ["Delete"], destructive: ["Delete"] });
  const dialog = await opened();
  expect(dialog.enter).toEqual([]);
  expect(dialog.win.pressWindowAction("default")).toBe(false);
  dialog.press("Delete");
  expect(await answer).toBe("Delete");
});
