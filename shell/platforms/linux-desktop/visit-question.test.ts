import { afterEach, beforeEach, expect, jest, test } from "bun:test";
import { memoryWidgetState } from "../../../sdk/gui/internal/host-services.ts";
import { windowFrameNode } from "../../../sdk/gui/internal/window-frame/frame-node.ts";
import { windowSystem } from "../../../sdk/gui/internal/window-system.ts";
import { recordingWindowEnvironment } from "../../../sdk/gui/test-environment.ts";
import { Button, type Widget, type Window } from "../../../sdk/gui/toolkit.ts";
import type { VisitAnswer } from "../../../sdk/platform/native/linux/visit-wire.ts";
import { bindAppRuntime } from "../../../sdk/system/apps.ts";
import type { AppRuntime } from "../../../sdk/system/apps/internal/app-runtime.ts";
import { installDesktopEnvironment } from "../../../sdk/system/environment/internal/ui-environment.ts";
import { createDesktopWindowMounts } from "../../../sdk/system/windows/internal/browser-window-mounts.ts";
import { bindDesktopWindowSystem } from "../../../sdk/system/windows/internal/desktop-window-binding.ts";
import { DesktopWindowSystem } from "../../../sdk/system/windows/internal/desktop-window-system.ts";
import { createMountedWindowHost } from "../../../sdk/system/windows/internal/mounted-window-host.ts";
import { environmentRootHost } from "../../../sdk/system/windows/internal/semantic-window-mounts.ts";
import { bindWindowMounts } from "../../../sdk/system/windows/mount.ts";
import { askAboutVisit } from "./visit-question.ts";

let win: Window;
let answered: VisitAnswer | undefined;
let over: AbortController;
let releases: (() => void)[];

/** Lets what waits for no timer go on. */
const settle = async () => {
  for (let turn = 0; turn < 50; turn++) await Promise.resolve();
};
const buttons = (node: Widget): Button[] => [
  ...(node instanceof Button ? [node] : []),
  ...node.childNodes.flatMap(buttons),
];
const enabled = () =>
  Object.fromEntries(buttons(win).map((each) => [each.getText(), each.isEnabled()]));

beforeEach(async () => {
  jest.useFakeTimers();
  const host = recordingWindowEnvironment(1024, 720, {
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
  const unbind = [
    installDesktopEnvironment(host.environment),
    bindDesktopWindowSystem(system),
    bindAppRuntime({ APPS: {}, captureProcessScope: () => null } as unknown as AppRuntime),
  ];
  let mounted: Window | undefined;
  releases = [
    bindWindowMounts({
      ...mounts,
      async mountExistingWindow(...given) {
        return (mounted = await mounts.mountExistingWindow(...given));
      },
    }),
    () => {
      mounts.dispose();
    },
    () => {
      system.dispose();
    },
    ...unbind.reverse(),
    () => {
      host.environment.dispose();
    },
  ];
  answered = undefined;
  over = new AbortController();
  void askAboutVisit(
    { title: "Remote Desktop", message: "Ada wants to see your desktop." },
    over.signal,
    host.environment,
  ).then((answer) => {
    answered = answer;
  });
  await settle();
  if (!mounted) throw new Error("The question does not show");
  win = mounted;
});
afterEach(() => {
  jest.useRealTimers();
  for (const release of releases) release();
});

test("Enter says no, and neither agrees nor blocks", async () => {
  jest.advanceTimersByTime(1500);
  expect(win.pressWindowAction("default")).toBe(true);
  await settle();
  expect(answered).toBe("deny");
});

test("Escape says no", async () => {
  windowFrameNode(win)._windowKeyHandler()?.({
    key: "Escape",
    code: "Escape",
    ctrl: false,
    meta: false,
    alt: false,
    shift: false,
    inText: false,
  });
  await settle();
  expect(answered).toBe("deny");
});

test("it can be agreed to only once it could be read", () => {
  const no = { Block: true, Deny: true };
  expect(enabled()).toEqual({ ...no, "Always Allow": false, "Allow Once": false });
  jest.advanceTimersByTime(990);
  expect(enabled()).toEqual({ ...no, "Always Allow": false, "Allow Once": false });
  jest.advanceTimersByTime(20);
  expect(enabled()).toEqual({ ...no, "Always Allow": true, "Allow Once": true });
});

test("closing it says no", async () => {
  windowSystem(win).pressCloseBox();
  await settle();
  expect(answered).toBe("deny");
});

test("one nobody has a use for any more goes, unanswered", async () => {
  over.abort();
  await settle();
  expect([win.isClosed(), answered]).toEqual([true, undefined]);
});
