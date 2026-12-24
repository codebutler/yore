// What a program may ask the user at any moment: a key or a press that was
// meant for something else agrees to none of it.
import { afterEach, beforeEach, describe, expect, jest, spyOn, test } from "bun:test";
import { memoryWidgetState } from "../../../sdk/gui/internal/host-services.ts";
import { windowSystem } from "../../../sdk/gui/internal/window-system.ts";
import { recordingWindowEnvironment } from "../../../sdk/gui/test-environment.ts";
import { Button, Window } from "../../../sdk/gui/toolkit.ts";
import type { WidgetNode } from "../../../sdk/gui/widget-kernel.ts";
import type { KeyInput } from "../../../sdk/platform/keyboard.ts";
import { bindStorageHost, type KeyValueStorage } from "../../../sdk/platform/storage-host.ts";
import { bindAppRuntime } from "../../../sdk/system/apps.ts";
import type { AppRuntime } from "../../../sdk/system/apps/internal/app-runtime.ts";
import { askToAllow } from "../../../sdk/system/dialog/internal/ask-to-allow.ts";
import { READ_MS } from "../../../sdk/system/dialog/internal/in-front.ts";
import {
  asksPermission,
  takeQuestionAway,
} from "../../../sdk/system/dialog/internal/permission-questions.ts";
import {
  desktopEnvironment,
  installDesktopEnvironment,
} from "../../../sdk/system/environment/internal/ui-environment.ts";
import { promptUplinkConsent } from "../../../sdk/system/vnet/internal/wan/consent.ts";
import { loadWanPrefs, saveWanPrefs } from "../../../sdk/system/vnet/wan/config.ts";
import { stat } from "node:fs/promises";
import { bindLifecycleHost } from "../../../sdk/platform/lifecycle.ts";
import { createDesktopWindowMounts } from "../../../sdk/system/windows/internal/browser-window-mounts.ts";
import { bindDesktopWindowSystem } from "../../../sdk/system/windows/internal/desktop-window-binding.ts";
import { DesktopWindowSystem } from "../../../sdk/system/windows/internal/desktop-window-system.ts";
import { createMountedWindowHost } from "../../../sdk/system/windows/internal/mounted-window-host.ts";
import { environmentRootHost } from "../../../sdk/system/windows/internal/semantic-window-mounts.ts";
import { bindWindowMounts, mountBuiltWindow } from "../../../sdk/system/windows/mount.ts";
import { askWhat, askWhere } from "./capture-view.ts";

let host: ReturnType<typeof recordingWindowEnvironment>;
let system: DesktopWindowSystem;
let mounted: Window | undefined;
let releases: (() => void)[];

const memory = (): KeyValueStorage => {
  const map = new Map<string, string>();
  return {
    get: (key) => map.get(key) ?? null,
    set: (key, value) => void map.set(key, value),
    delete: (key) => void map.delete(key),
    clear: () => {
      map.clear();
    },
    entries: (prefix = "") => [...map].filter(([key]) => key.startsWith(prefix)),
  };
};
/** Lets what waits for no timer go on. */
const settle = async () => {
  // Real time passes, on whatever clock the test has.
  const end = Bun.nanoseconds() + 25_000_000;
  for (let turn = 0; turn < 20 || (turn < 2000 && Bun.nanoseconds() < end); turn++) {
    await stat(import.meta.path);
    host.scheduler.flush();
  }
};
const buttons = (node: WidgetNode): Button[] => [
  ...(node instanceof Button ? [node] : []),
  ...node.childNodes.flatMap(buttons),
];

beforeEach(() => {
  jest.useFakeTimers();
  mounted = undefined;
  host = recordingWindowEnvironment(1024, 720, {
    host: { windows: createMountedWindowHost(), widgetState: memoryWidgetState() },
  });
  system = new DesktopWindowSystem(host.scheduler, {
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
    bindStorageHost({ local: memory(), session: memory(), onLocalChange: () => () => {} }),
    installDesktopEnvironment(host.environment),
    bindDesktopWindowSystem(system),
    bindAppRuntime({ APPS: {}, captureProcessScope: () => null } as unknown as AppRuntime),
  ];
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
});
afterEach(() => {
  jest.useRealTimers();
  for (const release of releases) release();
});

describe.each<[string, string, unknown, unknown, () => Promise<unknown>]>([
  [
    "whether a program may take pictures",
    "Allow",
    true,
    false,
    () =>
      askToAllow({
        title: "Screenshots",
        body: "Allow Cheese to take screenshots?",
        agree: "Allow",
        refuse: "Don't Allow",
      }),
  ],
  [
    "what a program may see",
    "Share",
    "screen",
    null,
    () =>
      askWhat({
        title: "Share Your Screen",
        message: "What do you want to share with Meet?",
        okLabel: "Share",
        offered: [{ id: "screen", label: "Whole Screen", icon: "px-monitor", root: null }],
      }),
  ],
  [
    "whether the Internet may be reached",
    "Connect",
    true,
    false,
    () => {
      saveWanPrefs({ ...loadWanPrefs(), enabled: false });
      return promptUplinkConsent("example.org");
    },
  ],
])("%s", (_name, agree, yes, no, ask) => {
  /** The question comes while the user is in a window of their own. */
  const come = async () => {
    const own = await mountBuiltWindow(
      { app: "notes", title: "Notes", width: 300, height: 200 },
      new Window(),
    );
    system.activateFromPress(own, 1);
    mounted = undefined;
    const seen: { answer?: unknown } = {};
    void ask().then((answer) => {
      seen.answer = answer;
    });
    await settle();
    const win = mounted as Window | undefined;
    const agrees = win && buttons(win).find((each) => each.getText() === agree);
    if (!win || !agrees) throw new Error("The question does not show");
    return { own, win, agrees, seen };
  };

  test("an Enter as it opens answers nothing, and goes where the user types", async () => {
    const { own, win, seen } = await come();
    expect([own.isActive(), win.isActive()]).toEqual([true, false]);
    expect(win.pressWindowAction("default")).toBe(false);
    await settle();
    expect(seen).toEqual({});
  });

  test("a press agrees only once it could be read", async () => {
    const { agrees, seen } = await come();
    agrees.activate();
    await settle();
    expect(seen).toEqual({});
    jest.advanceTimersByTime(READ_MS + 10);
    agrees.activate();
    await settle();
    expect(seen).toEqual({ answer: yes });
  });

  test("once it could be read, Enter still agrees to nothing, and Escape refuses", async () => {
    const { win, seen } = await come();
    jest.advanceTimersByTime(READ_MS + 10);
    system.activateFromPress(win, 1);
    expect(win.pressWindowAction("default")).toBe(false);
    expect(win.pressWindowAction("cancel")).toBe(true);
    await settle();
    expect(seen).toEqual({ answer: no });
  });
});

test("Never Allow is a no that is kept, and is offered only when it is given", async () => {
  let chosen = 0;
  const answered = askToAllow({
    title: "Share Your Screen",
    body: "Share your screen with Meet?",
    agree: "Share",
    refuse: "Cancel",
    neverAgain: { note: "Refuses whatever Meet asks.", choose: () => void chosen++ },
  });
  await settle();
  const found = mounted && buttons(mounted).find((each) => each.getText() === "Never Allow");
  // It gives nothing away, so it need not wait.
  found?.activate();
  await settle();
  expect(await answered).toBe(false);
  expect(chosen).toBe(1);
});

test("a question that a visitor takes away has no answer, where whoever asked wants to know", async () => {
  const question = {
    title: "Camera",
    body: "Meet wants it.",
    agree: "Allow",
    refuse: "Don't Allow",
  };
  const away = new AbortController();
  let answer: unknown;
  void askToAllow({
    ...question,
    signal: away.signal,
    takenAway() {
      away.abort();
    },
  }).then((said) => {
    answer = said;
  });
  await settle();
  const root = mounted && windowSystem(mounted).frameId();
  if (!root) throw new Error("The question does not show");
  expect(takeQuestionAway(root)).toBe(true);
  await settle();
  // Its window is gone once it has faded away.
  host.scheduler.advance(1000);
  await settle();
  expect(asksPermission(root)).toBe(false);
  expect(answer).toBeUndefined();

  // To another the Escape goes as it is, and is a no.
  void askToAllow(question);
  await settle();
  const other = windowSystem(mounted ?? new Window()).frameId();
  expect(other).not.toBe(root);
  expect([asksPermission(other), takeQuestionAway(other)]).toEqual([true, false]);
});

test("the screen can be locked while a program has the user pick a place on it", async () => {
  const environment = desktopEnvironment();
  let hear: ((key: KeyInput) => unknown) | undefined;
  const push = spyOn(environment.services.keyboard, "push").mockImplementation((name, handler) => {
    if (name === "screen-area") hear = handler as typeof hear;
    return () => {};
  });
  const caller = new AbortController();
  const picked = askWhere(environment, { point: true, signal: caller.signal });
  const key = (name: string, meta = false) =>
    hear?.({ kind: "down", key: name, meta, ctrl: false, alt: false, shift: false } as KeyInput);
  expect(key("a")).toBe(true);
  expect(key("l")).toBe(true);
  expect(key("l", true)).toBe(false);
  expect(key("Escape")).toBe(true);
  expect(await picked).toBeNull();
  push.mockRestore();
});
