// Close to tray on the real run host (runtime.ts) with the desktop's own
// window host (mounted-window-host.ts): a form's close box hides it while
// the program has a tray icon, the program keeps running, and showing the
// form brings the same loaded form back.

import { afterAll, beforeAll, expect, test } from "bun:test";
import { windowSystem } from "../../gui/internal/widgets/window.ts";
import type { Window } from "../../gui/toolkit.ts";
import { attachHostServices } from "../../gui/internal/host-services.ts";
import { recordingWindowEnvironment } from "../../gui/test-environment.ts";
import { required as strictFixture } from "../../std/testing/required.ts";
import { promiseFrom } from "../../std/promise.ts";
import { bindTestStorage } from "../../platform/storage-test-fixture.ts";
import { appWindows, bindAppRuntime, listRunningProcesses, quitApp } from "../../system/apps.ts";
import { createAppRuntime } from "../../system/apps/internal/app-runtime.ts";
import type { AppFactoryContext } from "../../system/apps/internal/app-registry-types.ts";
import { installDesktopEnvironment } from "../../system/environment/internal/ui-environment.ts";
import { bindWindowMounts } from "../../system/windows/mount.ts";
import { createDesktopWindowMounts } from "../../system/windows/internal/browser-window-mounts.ts";
import { bindDesktopWindowSystem } from "../../system/windows/internal/desktop-window-binding.ts";
import { createDesktopWindowSystem } from "../../system/windows/internal/desktop-window-binding.ts";
import { on as busOn } from "../../system/bus.ts";
import { TOPIC_WINDOW_CLOSED } from "../../system/windows.ts";
import type { WindowClosedSettlement } from "../../system/windows/internal/window-close-events.ts";
import { createMountedWindowHost } from "../../system/windows/internal/mounted-window-host.ts";
import { environmentRootHost } from "../../system/windows/internal/semantic-window-mounts.ts";
import { setCode } from "./form-model.ts";
import { blankProject, replaceForm } from "./project-model.ts";
import { startRun, type RunHandle, type RunOutput } from "./runtime.ts";
import { closeWindow } from "../../system/windows.ts";
import { wireByName } from "./test-wiring.ts";
import { until as awaitUntil } from "../test-vm.ts";

/** The made apps these tests run, each its own catalog entry. */
const PROBES = [
  "tray-probe",
  "close-box-probe",
  "window-close-probe",
  "quit-probe",
  "last-window-probe",
];

const host = recordingWindowEnvironment(1024, 720, { host: null });
const releases: (() => void)[] = [];
beforeAll(() => {
  releases.push(bindTestStorage(new Map()));
  // The desktop's own window system and close notifications, so the app
  // runtime tracks the probes' windows and drops a record whose last window
  // closed, as on the desktop.
  const system = createDesktopWindowSystem(host.scheduler);
  releases.push(installDesktopEnvironment(host.environment));
  releases.push(bindDesktopWindowSystem(system));
  releases.push(
    bindAppRuntime(
      createAppRuntime({
        catalog: Object.fromEntries(
          PROBES.map((id) => [id, { label: id, kind: "app" as const, category: "tool" }]),
        ),
        events: {
          processesChanged() {},
          servicesChanged() {},
          onWindowClosed: (handler) => busOn<WindowClosedSettlement>(TOPIC_WINDOW_CLOSED, handler),
        },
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

const FORM = `import "gui/toolkit" for Window
import "system/tray" for Tray
class Window1 is Window {
  Window_Load() {
    Tray.add({"id": "probe-tray", "label": "Probe"})
    System.print("ready")
  }
  Window_Unload() { System.print("unload") }
  probe() { System.print("alive %(isLoaded()) %(isShowing())") }
}`;

interface Probe {
  readonly app: string;
  readonly handle: RunHandle;
  readonly form: Window;
  readonly printed: string[];
  readonly output: RunOutput[];
}

/** Run a one-form made app (its Load adds a tray icon) as `app`, until its
 *  form is on the desktop. */
async function startProbe(app: string, closeToTray: boolean): Promise<Probe> {
  const blank = blankProject();
  const formed = replaceForm(blank, "f_1", setCode(blank.forms[0].doc, FORM));
  const p = {
    ...formed,
    project: { ...formed.project, app: { ...formed.project.app, closeToTray } },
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
    { app, mode: "app", title: "Tray probe", path: "", placeKey: app },
  );
  await awaitUntil(() => {
    host.scheduler.flush();
    return printed.includes("ready") && handle.windows().length === 1;
  }, "startup");
  const form = strictFixture(handle.windows()[0], "expected the form's window");
  await awaitUntil(() => {
    host.scheduler.flush();
    return windowSystem(form).onDesktop();
  }, "the form on the desktop");
  expect(appWindows(app)).toEqual([form]);
  return { app, handle, form, printed, output };
}

/** The program ended: its VM is gone, its window has left the desktop
 *  (disposed, after the close effect's delay) and the app is no longer
 *  running. `unloads`: whether its Unload ran (a quit ends the program's
 *  lifetime, which runs none). */
async function expectEnded(
  { app, handle, form, printed, output }: Probe,
  unloads: boolean,
): Promise<void> {
  await awaitUntil(() => {
    host.scheduler.advance(50);
    return handle.state() === "ended";
  }, "the run ending");
  await handle.ended;
  await awaitUntil(() => {
    host.scheduler.advance(50);
    return form.lifecycle === "disposed" && !listRunningProcesses().some((p) => p.id === app);
  }, "the window and the app leaving");
  expect(appWindows(app)).toEqual([]);
  expect(printed.includes("unload")).toBe(unloads);
  expect(output.filter((e) => e.kind === "error")).toEqual([]);
}

test("a form closed to the tray keeps its program running, and shows again", async () => {
  // A form put away by its window system reads isClosed(), yet it is still
  // loaded: the run must not end under its tray icon (Beacon and Tasks
  // vanished from the tray when their close box was pressed).
  const { handle, form, printed, output } = await startProbe("tray-probe", true);
  try {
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

// Without close to tray every close ends the program: maybeEnd no longer
// asks isClosed(), so these fail if a close only hid the form.
test("without close to tray, the close box ends the program", async () => {
  const probe = await startProbe("close-box-probe", false);
  try {
    windowSystem(probe.form).pressCloseBox();
    await expectEnded(probe, true);
  } finally {
    probe.handle.end();
    await probe.handle.ended;
  }
}, 20000);

test("the desktop's Close (Window ▸ Close) ends the program", async () => {
  const probe = await startProbe("window-close-probe", false);
  try {
    await closeWindow(probe.form);
    await expectEnded(probe, true);
  } finally {
    probe.handle.end();
    await probe.handle.ended;
  }
}, 20000);

test("quitting the app ends the program, even one closing to the tray", async () => {
  const probe = await startProbe("quit-probe", true);
  try {
    await quitApp("quit-probe");
    await expectEnded(probe, false);
  } finally {
    probe.handle.end();
    await probe.handle.ended;
  }
}, 20000);

test("a program with another window open ends when its last window closes", async () => {
  // Several windows (a document torn off into a window of its own, a
  // window built in code): closing the form leaves the program running
  // for the other one, and closing that one ends it.
  const probe = await startProbe("last-window-probe", false);
  try {
    probe.handle.evaluate(
      'import "gui/toolkit" for Window\nWindow.new().title("Extra").show()\nSystem.print("extra")',
    );
    await awaitUntil(() => {
      host.scheduler.advance(50);
      return probe.printed.includes("extra") && appWindows(probe.app).length === 2;
    }, "the second window");
    const extra = strictFixture(
      appWindows(probe.app).find((win) => win !== probe.form),
      "expected the second window",
    );
    windowSystem(probe.form).pressCloseBox();
    await awaitUntil(() => {
      host.scheduler.advance(50);
      return probe.form.lifecycle === "disposed";
    }, "the form closing");
    expect(probe.printed).toContain("unload");
    for (let i = 0; i < 10; i++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
      host.scheduler.advance(50);
    }
    expect(probe.handle.state()).toBe("running");
    expect(appWindows(probe.app)).toEqual([extra]);
    await closeWindow(extra);
    await expectEnded({ ...probe, form: extra }, true);
  } finally {
    probe.handle.end();
    await probe.handle.ended;
  }
}, 20000);
