import { afterEach, expect, test } from "bun:test";
import { memoryWidgetState } from "../../../sdk/gui/internal/host-services.ts";
import { windowSystem } from "../../../sdk/gui/internal/window-system.ts";
import { recordingWindowEnvironment } from "../../../sdk/gui/test-environment.ts";
import { Text, type Widget, type Window } from "../../../sdk/gui/toolkit.ts";
import { bindPermissionQuestionHost } from "../../../sdk/platform/permission-questions.ts";
import { computed, signal } from "../../../sdk/std/signal.ts";
import { bindAppRuntime } from "../../../sdk/system/apps.ts";
import type { AppRuntime } from "../../../sdk/system/apps/internal/app-runtime.ts";
import { asksPermission } from "../../../sdk/system/dialog/internal/permission-questions.ts";
import { installDesktopEnvironment } from "../../../sdk/system/environment/internal/ui-environment.ts";
import { createDesktopWindowMounts } from "../../../sdk/system/windows/internal/browser-window-mounts.ts";
import { bindDesktopWindowSystem } from "../../../sdk/system/windows/internal/desktop-window-binding.ts";
import { DesktopWindowSystem } from "../../../sdk/system/windows/internal/desktop-window-system.ts";
import { createMountedWindowHost } from "../../../sdk/system/windows/internal/mounted-window-host.ts";
import { environmentRootHost } from "../../../sdk/system/windows/internal/semantic-window-mounts.ts";
import { bindWindowMounts } from "../../../sdk/system/windows/mount.ts";
import { askAboutStrangers, freePlace, strangerRow } from "./stranger-view.ts";
import type { Stranger, Strangers } from "./strangers.ts";

const releases: Array<() => void> = [];
afterEach(() => {
  for (const release of releases.splice(0).reverse()) release();
});

const KEYS: Stranger = {
  address: "38:18:4C:AA:BB:CC",
  name: "Field Keys",
  isKeyboard: true,
  code: "482913",
  typed: 0,
  wrong: false,
};
const said = (at: Widget): string =>
  (at.isVisible() ? [at instanceof Text ? at.getText() : "", ...at.childNodes.map(said)] : [])
    .filter(Boolean)
    .join("\n");

const PAD: Stranger = { ...KEYS, address: "AA:00:00:00:00:01", name: "Pad", code: "100007" };

test("the login says one keyboard's number in a sentence, and has a line for each of several", () => {
  const strangers = signal<readonly Stranger[]>([]);
  const row = strangerRow(strangers);
  expect(said(row)).toBe("");
  strangers.set([KEYS]);
  expect(said(row)).toBe("New keyboard? Type\n482913\non it.");
  strangers.set([{ ...KEYS, code: null, wrong: true }]);
  expect(said(row)).toBe("New keyboard?\nToo many wrong numbers. Wait five minutes.");
  strangers.set([PAD, { ...KEYS, typed: 2 }]);
  expect(said(row)).toContain(
    "To use a new keyboard, type its number on it:\nPad\n100007\nField Keys\n482913\n••",
  );
  expect(said(row)).not.toContain("more");
  strangers.set([PAD, { ...KEYS, code: "000001", wrong: true }]);
  expect(said(row)).toContain("Field Keys\n000001\nWrong number.");
  strangers.set([{ ...PAD, code: null, wrong: true }, KEYS]);
  expect(said(row)).toContain(
    "Pad\nToo many wrong numbers. Wait five minutes.\nField Keys\n482913",
  );
  strangers.set([...Array.from({ length: 4 }, () => PAD), KEYS]);
  expect(said(row)).toContain("and 2 more");
  row.dispose();
});

test("a question has the middle, then a place of its own beside the others", () => {
  const area = { left: 0, top: 0, width: 1000, height: 640 };
  const size = { width: 400, height: 200 };
  const taken: Array<{ left: number; top: number; width: number; height: number }> = [];
  for (let at = freePlace(size, taken, area); at; at = freePlace(size, taken, area))
    taken.push({ ...at, ...size });
  expect(taken.map(({ left, top }) => [left, top])).toEqual([
    [300, 220],
    [300, 430],
    [300, 10],
  ]);
  // One the user moved aside leaves the middle free again.
  expect(freePlace(size, [{ ...size, left: 0, top: 0 }], area)).toEqual({ left: 300, top: 220 });
});

test("the desktop asks, Enter is no, and one let in meanwhile is not asked about", async () => {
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
  const windows: Window[] = [];
  /** What the desktop is told, were this a program of its own. */
  const told: string[] = [];
  releases.push(
    bindPermissionQuestionHost({
      async asking() {
        await Bun.sleep(5);
        told.push(`asks, ${String(windows.length)} shown`);
        return () => void told.push("over");
      },
    }),
    installDesktopEnvironment(host.environment),
    bindDesktopWindowSystem(system),
    bindAppRuntime({ APPS: {}, captureProcessScope: () => null } as unknown as AppRuntime),
    bindWindowMounts({
      ...mounts,
      async mountExistingWindow(existing, manifest, scope) {
        const win = await mounts.mountExistingWindow(existing, manifest, scope);
        windows.push(win);
        return win;
      },
    }),
  );
  const asked = signal<readonly Stranger[]>([]);
  const answers: string[] = [];
  const strangers: Strangers = {
    asked,
    typing: computed(() => asked.get().filter((each) => each.isKeyboard)),
    start() {},
    take: () => false,
    use(address) {
      answers.push(`use ${address}`);
      asked.set(asked.get().filter((each) => each.address !== address));
    },
    leave(address) {
      answers.push(`leave ${address}`);
      asked.set(asked.get().filter((each) => each.address !== address));
    },
    forgetGuests() {},
    dispose() {},
  };
  releases.push(askAboutStrangers(strangers, 5));
  const until = async (so: () => boolean) => {
    while (!so()) {
      // A window that closes is gone once it has faded away.
      host.scheduler.advance(50);
      await Bun.sleep(1);
    }
  };
  const question = async (): Promise<Window> => {
    for (;;) {
      const win = windows[0];
      if (win && asksPermission(windowSystem(win).frameId())) {
        windows.length = 0;
        return win;
      }
      await Bun.sleep(1);
    }
  };
  /** What came without need, a while after it would have. */
  const shown = async () => {
    await Bun.sleep(40);
    return windows.splice(0);
  };

  // Paired in the Chooser: on the list before anybody is asked.
  asked.set([KEYS]);
  asked.set([]);
  expect(await shown()).toEqual([]);

  asked.set([KEYS]);
  const first = await question();
  // Nothing that is sent answers it, from before it shows until it is gone.
  expect(told).toEqual(["asks, 0 shown"]);
  const root = windowSystem(first).frameId();
  expect(asksPermission(root)).toBe(true);
  // Typing its number does not ask again.
  asked.set([{ ...KEYS, typed: 3 }]);
  expect(await shown()).toEqual([]);
  expect(said(first)).toContain(
    "Allow “Field Keys” to type on this computer?\nOr type\n482913\non it.\n•••",
  );
  // The button that has the keys, for Enter and for Escape.
  expect(first.pressWindowAction("cancel")).toBe(true);
  await until(() => answers.length > 0 && told.length > 1);
  expect(answers).toEqual([`leave ${KEYS.address}`]);
  expect(told).toEqual(["asks, 0 shown", "over"]);
  expect(asksPermission(root)).toBe(false);

  // Each has a question of its own, and one does not take another's away.
  asked.set([KEYS]);
  const keys = await question();
  asked.set([{ ...PAD, isKeyboard: false }, KEYS]);
  const mouse = await question();
  expect(said(keys)).toContain("482913");
  expect(said(mouse)).toContain("Allow “Pad” to control this computer?");
  expect(said(mouse)).not.toMatch(/\d{6}/);
  // It turns out to have keys as well.
  asked.set([PAD, KEYS]);
  expect(said(mouse)).toContain("Allow “Pad” to type on this computer?\nOr type\n100007");
  asked.set([KEYS]);
  await until(() => !mouse.isVisible());
  expect([keys.isVisible(), mouse.isVisible()]).toEqual([true, false]);
});
