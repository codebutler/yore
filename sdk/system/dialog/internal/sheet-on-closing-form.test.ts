import { fixturePromise } from "../../../std/testing/promise.ts";
import { required as requireFixture } from "../../../std/testing/required.ts";
// A Form whose Unload is running is closed (`isClosed()` from close() on)
// and still on its desktop: a dialog its Unload raises ("Save changes?") is
// a sheet on it, and a form shown as a dialog on it is not refused as a
// retired owner. Reachability reads the window's presence, not isClosed().

import { afterAll, beforeAll, expect, test } from "bun:test";
import { Form } from "../../../gui/form.ts";
import { Window } from "../../../gui/toolkit.ts";
import { windowSystem } from "../../../gui/internal/window-system.ts";
import { recordingWindowEnvironment } from "../../../gui/test-environment.ts";
import { installDesktopEnvironment } from "../../environment/internal/ui-environment.ts";
import { bindWindowMounts, mountBuiltWindow } from "../../windows/mount.ts";
import { createDesktopWindowMounts } from "../../windows/internal/browser-window-mounts.ts";
import { bindDesktopWindowSystem } from "../../windows/internal/desktop-window-binding.ts";
import { DesktopWindowSystem } from "../../windows/internal/desktop-window-system.ts";
import { environmentRootHost } from "../../windows/internal/semantic-window-mounts.ts";
import { sheetIsReachableOn } from "../../windows/internal/sheet-reachability.ts";
import { bindAppRuntime } from "../../apps.ts";
import { createAppRuntime } from "../../apps/internal/app-runtime.ts";
import type { AppFactoryContext } from "../../apps/internal/app-registry-types.ts";

const host = recordingWindowEnvironment(1024, 720);
const releases: (() => void)[] = [];
beforeAll(() => {
  const system = new DesktopWindowSystem(host.scheduler, {
    windowsChanged() {},
    windowOpened() {},
    windowClosing() {},
    windowClosed() {},
  });
  releases.push(installDesktopEnvironment(host.environment));
  releases.push(bindDesktopWindowSystem(system));
  releases.push(
    bindAppRuntime(
      createAppRuntime({
        catalog: {},
        events: { processesChanged() {}, servicesChanged() {}, onWindowClosed: () => () => {} },
        scheduling: {
          setTimeout,
          clearTimeout,
          setInterval,
          clearInterval,
          scheduleFrame: () => () => {},
        },
        windows: { showHideMilliseconds: 0, close: () => fixturePromise(() => true) },
        createFactoryContext: (scope) => ({ appId: scope.appId }) as AppFactoryContext,
        loadDevelopmentHost: () => {
          return fixturePromise(() => {
            throw new Error("No development host");
          });
        },
      }),
    ),
  );
  const mounts = createDesktopWindowMounts({
    environment: host.environment,
    windowSystem: system,
    geometry: { load: () => null, save() {} },
    root: environmentRootHost(host.environment),
  });
  releases.push(
    bindWindowMounts(mounts),
    () => {
      mounts.dispose();
    },
    () => {
      system.dispose();
    },
  );
});
afterAll(() => {
  for (const release of releases.reverse()) release();
});

async function settle(): Promise<void> {
  for (let i = 0; i < 20; i++) {
    await new Promise((resolve) => setTimeout(resolve, 1));
    host.scheduler.flush();
  }
}

test("a form whose Unload runs is still a sheet's parent until its window goes", async () => {
  const form = new Form().title("Note A").setBodySize(200, 100);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const seen: boolean[] = [];
  let sheet: Promise<unknown> | null = null;
  form.onUnload(async () => {
    seen.push(form.isClosed(), sheetIsReachableOn(form), windowSystem(form).onDesktop());
    // A window shown as a sheet on it now (another form's showDialog with
    // it as the owner) is no retired owner's.
    const save = new Window().title("Save changes?");
    sheet = mountBuiltWindow(
      { app: "probe", title: "Save", contentWidth: 120, contentHeight: 60, sheet: form },
      save,
    ).then(
      () => "mounted",
      (error: unknown) => (error instanceof Error ? error.name : String(error)),
    );
    await gate;
  });
  // On the desktop the way the desktop's window host puts a Form there.
  await form.load();
  await mountBuiltWindow(
    { app: "probe", title: "Note A", contentWidth: 200, contentHeight: 100 },
    form,
  );
  await settle();
  expect(windowSystem(form).onDesktop()).toBe(true);
  const closing = form.close();
  await settle();
  // Closed, and still a valid sheet parent while its Unload runs.
  expect(seen).toEqual([true, true, true]);
  expect(form.isVisible()).toBe(true);
  const sheetCompletion = requireFixture<Promise<unknown>>(
    sheet,
    "sheet-on-closing-form.test.ts:116: expected sheet completion",
  );
  expect(await sheetCompletion).toBe("mounted");
  release();
  await closing;
  await settle();
  expect(sheetIsReachableOn(form)).toBe(false);
});
