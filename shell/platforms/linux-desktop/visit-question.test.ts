import { afterEach, beforeEach, expect, jest, test } from "bun:test";
import { stat } from "node:fs/promises";
import { memoryWidgetState } from "../../../sdk/gui/internal/host-services.ts";
import { windowSystem } from "../../../sdk/gui/internal/window-system.ts";
import { recordingWindowEnvironment } from "../../../sdk/gui/test-environment.ts";
import { Button, type Widget, type Window } from "../../../sdk/gui/toolkit.ts";
import { bindLifecycleHost } from "../../../sdk/platform/lifecycle.ts";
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

let host: ReturnType<typeof recordingWindowEnvironment>;
let win: Window;
let answered: VisitAnswer | undefined;
let gone: boolean;
let over: AbortController;
let releases: (() => void)[];

/** Lets what waits for no timer go on. */
const settle = async () => {
  // Real time passes, on whatever clock the test has.
  const end = Bun.nanoseconds() + 25_000_000;
  for (let turn = 0; turn < 20 || (turn < 2000 && Bun.nanoseconds() < end); turn++) {
    await stat(import.meta.path);
    host.scheduler.flush();
  }
};
/** Lets a window that closes leave the screen. */
const leave = async () => {
  await settle();
  host.scheduler.advance(1000);
  await settle();
};
const buttons = (node: Widget): Button[] => [
  ...(node instanceof Button ? [node] : []),
  ...node.childNodes.flatMap(buttons),
];
const enabled = () =>
  Object.fromEntries(buttons(win).map((each) => [each.getText(), each.isEnabled()]));

beforeEach(async () => {
  jest.useFakeTimers();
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
  const unbind = [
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
  gone = false;
  const asked = askAboutVisit(
    { title: "Screen Sharing", message: "Allow Ada to see your screen?" },
    over.signal,
  );
  void asked.answer.then((answer) => {
    answered = answer;
  });
  void asked.gone.then(() => {
    gone = true;
  });
  await settle();
  if (!mounted) throw new Error("The question does not show");
  win = mounted;
});
afterEach(() => {
  jest.useRealTimers();
  for (const release of releases) release();
});

test("Escape says no, and no key agrees", async () => {
  jest.advanceTimersByTime(1500);
  expect(win.pressWindowAction("default")).toBe(false);
  expect(win.pressWindowAction("cancel")).toBe(true);
  await settle();
  expect(answered).toBe("deny");
  await leave();
  expect(gone).toBe(true);
});

test("it can be agreed to only once it could be read", () => {
  const no = { Block: true, "Don't Allow": true };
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
  await leave();
  expect([win.isClosed(), answered, gone]).toEqual([true, undefined, true]);
});
