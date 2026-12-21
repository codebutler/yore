// Close to tray on the real run host (runtime.ts) with the desktop's own
// window host (mounted-window-host.ts): a form's close box hides it while
// the program has a tray icon, the program keeps running, and showing the
// form brings the same loaded form back.

import { afterAll, beforeAll, expect, test } from "bun:test";
import { windowSystem } from "../../gui/internal/widgets/window.ts";
import { attachHostServices } from "../../gui/internal/host-services.ts";
import { recordingWindowEnvironment } from "../../gui/test-environment.ts";
import { required as strictFixture } from "../../std/testing/required.ts";
import { promiseFrom } from "../../std/promise.ts";
import { bindTestStorage } from "../../platform/storage-test-fixture.ts";
import { bindAppRuntime } from "../../system/apps.ts";
import { createAppRuntime } from "../../system/apps/internal/app-runtime.ts";
import type { AppFactoryContext } from "../../system/apps/internal/app-registry-types.ts";
import { installDesktopEnvironment } from "../../system/environment/internal/ui-environment.ts";
import { bindWindowMounts } from "../../system/windows/mount.ts";
import { createDesktopWindowMounts } from "../../system/windows/internal/browser-window-mounts.ts";
import { bindDesktopWindowSystem } from "../../system/windows/internal/desktop-window-binding.ts";
import { DesktopWindowSystem } from "../../system/windows/internal/desktop-window-system.ts";
import { createMountedWindowHost } from "../../system/windows/internal/mounted-window-host.ts";
import { environmentRootHost } from "../../system/windows/internal/semantic-window-mounts.ts";
import { setCode } from "./form-model.ts";
import { blankProject, replaceForm } from "./project-model.ts";
import { startRun, type RunOutput } from "./runtime.ts";
import { wireByName } from "./test-wiring.ts";
import { until as awaitUntil } from "../test-vm.ts";

const host = recordingWindowEnvironment(1024, 720, { host: null });
const releases: (() => void)[] = [];
beforeAll(() => {
  releases.push(bindTestStorage(new Map()));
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
        windows: { showHideMilliseconds: 0, close: () => promiseFrom(() => true) },
        // The run's process record only: nothing here launches an app.
        createFactoryContext: (scope) => ({ appId: scope.appId }) as AppFactoryContext,
        loadDevelopmentHost: () =>
          promiseFrom(() => {
            throw new Error("No development host");
          }),
      }),
    ),
  );
  const mounts = createDesktopWindowMounts({
    environment: host.environment,
    windowSystem: system,
    geometry: { load: () => null, save() {} },
    root: environmentRootHost(host.environment),
  });
  // The desktop's window host: its hide puts the window away as the
  // desktop does (hideWindowGroup), so the frame reads closed.
  attachHostServices(host.environment, {
    windows: createMountedWindowHost({ defaultApp: "wrench-run" }),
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

test("a form closed to the tray keeps its program running, and shows again", async () => {
  // A form put away by its window system reads isClosed(), yet it is still
  // loaded: the run must not end under its tray icon (Beacon and Tasks
  // vanished from the tray when their close box was pressed).
  const blank = blankProject();
  const traying = replaceForm(
    blank,
    "f_1",
    setCode(
      blank.forms[0].doc,
      `import "gui/toolkit" for Window
import "system/tray" for Tray
class Window1 is Window {
  Window_Load() {
    Tray.add({"id": "probe-tray", "label": "Probe"})
    System.print("ready")
  }
  Window_Unload() { System.print("unload") }
  probe() { System.print("alive %(isLoaded()) %(isShowing())") }
}`,
    ),
  );
  const p = {
    ...traying,
    project: { ...traying.project, app: { ...traying.project.app, closeToTray: true } },
  };
  const printed: string[] = [];
  const output: RunOutput[] = [];
  const handle = startRun(
    wireByName(p),
    {
      output: (e) => void output.push(e),
      print: (e) => void printed.push(e.text),
      state() {},
      diagnostics() {},
      showCode() {},
      code: () => "",
      projectName: () => "Tray probe",
    },
    { app: "wrench-run", mode: "app", title: "Tray probe", path: "", placeKey: "tray-probe" },
  );
  try {
    await awaitUntil(() => {
      host.scheduler.flush();
      return printed.includes("ready") && handle.windows().length === 1;
    }, "startup");
    const form = strictFixture(handle.windows()[0], "expected the form's window");
    await awaitUntil(() => {
      host.scheduler.flush();
      return windowSystem(form).onDesktop();
    }, "the form on the desktop");
    windowSystem(form).pressCloseBox();
    await awaitUntil(() => {
      host.scheduler.flush();
      return !windowSystem(form).onDesktop();
    }, "the form put away");
    // Let the VM go quiet: the run would end here if a hidden form counted
    // as closed.
    for (let i = 0; i < 10; i++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
      host.scheduler.flush();
    }
    expect(handle.state()).toBe("running");
    handle.evaluate("Windows.Window1.probe()");
    await awaitUntil(() => {
      host.scheduler.flush();
      return printed.some((line) => line.startsWith("alive"));
    }, "the program answering");
    expect(printed).toContain("alive true false");
    handle.evaluate("Windows.Window1.show()");
    // The tray's show puts it back: the same form, still loaded.
    await awaitUntil(() => {
      host.scheduler.flush();
      if (!printed.includes("alive true true")) handle.evaluate("Windows.Window1.probe()");
      return printed.includes("alive true true");
    }, "the form shown again");
    expect(printed).not.toContain("unload");
    expect(output.filter((e) => e.kind === "error")).toEqual([]);
  } finally {
    handle.end();
    await handle.ended;
  }
}, 20000);
