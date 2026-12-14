import { promiseFrom } from "../../std/promise.ts";
import { required as strictFixture } from "../../std/testing/required.ts";
// Made visuals run through the real VM and generated wallpaper service.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { bindAppRuntime } from "../../system/apps.ts";
import { createAppRuntime } from "../../system/apps/internal/app-runtime.ts";
import type { AppFactoryContext } from "../../system/apps/internal/app-registry-types.ts";
import { bindWindowMounts } from "../../system/windows/mount.ts";
import { createDesktopWindowMounts } from "../../system/windows/internal/browser-window-mounts.ts";
import { bindDesktopWindowSystem } from "../../system/windows/internal/desktop-window-binding.ts";
import { DesktopWindowSystem } from "../../system/windows/internal/desktop-window-system.ts";
import { environmentRootHost } from "../../system/windows/internal/semantic-window-mounts.ts";
import { addControl, setCode } from "./form-model.ts";
import { addForm, blankProject, replaceForm, type ProjectDoc } from "./project-model.ts";
import { startRun, type RunCallbacks, type RunHandle, type RunOutput } from "./runtime.ts";
import { wireByName } from "./test-wiring.ts";
import { recordingWindowEnvironment } from "../../gui/test-environment.ts";
import { installDesktopEnvironment } from "../../system/environment/internal/ui-environment.ts";
import { attachHostServices } from "../../gui/internal/host-services.ts";
import { closeWindowPresentation } from "../../system/windows/internal/window-presentation-state.ts";
import { bindTestStorage } from "../../platform/storage-test-fixture.ts";

// App state reads need storage; a test realm binds none of its own.
let releaseStorage = () => {};
beforeAll(() => {
  releaseStorage = bindTestStorage(new Map());
});
afterAll(() => {
  releaseStorage();
});

const host = recordingWindowEnvironment(1024, 720, { host: null });
const releases: (() => void)[] = [];
let system: DesktopWindowSystem;
beforeAll(() => {
  system = new DesktopWindowSystem(host.scheduler, {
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
        loadDevelopmentHost: () => {
          return promiseFrom(() => {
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
  attachHostServices(host.environment, {
    windows: {
      present: (win, request) =>
        mounts.mountExistingWindow(
          win,
          {
            app: "wrench-run",
            title: request.title,
            width: 400,
            height: 260,
            ...(request.sheet && request.owner ? { sheet: request.owner } : {}),
          },
          null,
        ),
      close: (win) => void closeWindowPresentation(win),
    },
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

function project(): ProjectDoc {
  let p = addForm(blankProject(), "f_2").project;
  p = replaceForm(
    p,
    "f_1",
    setCode(
      strictFixture(p.forms[0], "expected p.forms[0]").doc,
      `import "gui/toolkit" for Window
class Window1 is Window {
  Window_Load() { System.print("ready") }
  Window_Unload() { System.print("unloaded") }
  toggle(shown, stamp) {
    if (shown) show() else hide()
    System.print(stamp)
  }
  detail() {
    Windows.Window2.show()
    System.print("detail-shown")
  }
}`,
    ),
  );
  const second = addControl(strictFixture(p.forms[1], "expected p.forms[1]").doc, "Button", {
    id: "c_2",
    rect: { x: 10, y: 10 },
  });
  p = replaceForm(
    p,
    "f_2",
    setCode(
      second.doc,
      `import "gui/toolkit" for Window
class Window2 is Window {
  Window_Load() { System.print("detail") }
}`,
    ),
  );
  return wireByName(p);
}

async function start(kind: "wallpaper" | "saver") {
  const printed: string[] = [];
  const output: RunOutput[] = [];
  let settled = false;
  const cb: RunCallbacks = {
    output: (e) => void output.push(e),
    print: (e) => void printed.push(e.text),
    settled: () => {
      if (printed.includes("ready")) settled = true;
    },
    state() {},
    diagnostics() {},
    showCode() {},
    code: () => "",
    projectName: () => "Layer probe",
  };
  const handle = startRun(project(), cb, {
    app: "wrench-run",
    mode: "app",
    title: "Layer probe",
    path: "",
    placeKey: "layer-probe",
    desktop: { kind },
  });
  const until = async (done: () => boolean) => {
    for (let i = 0; i < 300 && !done(); i++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
      host.scheduler.flush();
    }
    if (!done()) throw new Error(JSON.stringify({ printed, output, state: handle.state() }));
    expect({ done: done(), errors: output.filter((e) => e.kind === "error") }).toEqual({
      done: true,
      errors: [],
    });
  };
  try {
    await until(() => settled);
  } catch (error) {
    handle.end();
    throw error;
  }
  return { handle, printed, output, until };
}

async function value(handle: RunHandle, expression: string) {
  const [answer] = await handle.watch([expression]);
  return answer?.value;
}

for (const kind of ["wallpaper", "saver"] as const) {
  test(`${kind} keeps its generated handle and hides, shows, and raises that layer`, async () => {
    const { handle, printed, until } = await start(kind);
    try {
      expect(await value(handle, "Windows.Window1.layer_ != null")).toBe("true");
      expect(await value(handle, "Windows.Window1.layer_.kind")).toBe(kind);
      expect(await value(handle, "Windows.Window1.layer_.isVisible()")).toBe("true");
      handle.evaluate('Windows.Window1.toggle(false, "hidden")');
      await until(() => printed.includes("hidden"));
      expect(await value(handle, "Windows.Window1.layer_.isVisible()")).toBe("false");
      handle.evaluate('Windows.Window1.toggle(true, "shown")');
      await until(() => printed.includes("shown"));
      expect(await value(handle, "Windows.Window1.layer_.isVisible()")).toBe("true");
      handle.evaluate('Windows.Window1.toggle(false, "hidden-again")');
      await until(() => printed.includes("hidden-again"));
      handle.raise();
      expect(await value(handle, "Windows.Window1.layer_.isVisible()")).toBe("true");
    } finally {
      handle.end();
    }
  });
}

test("a watch waits for interprets asked for before it: a raise behind a queued Immediate line", async () => {
  const { handle, printed, until } = await start("wallpaper");
  try {
    // Nothing waits between the three: the watch must read the state the
    // hide and then the raise leave, not run ahead of the raise.
    handle.evaluate('Windows.Window1.toggle(false, "hidden-queued")');
    handle.raise();
    expect(await value(handle, "Windows.Window1.layer_.isVisible()")).toBe("true");
    await until(() => printed.includes("hidden-queued"));
  } finally {
    handle.end();
  }
});

test("disposing the generated layer unloads its Form; a secondary Form and new layer survive", async () => {
  const { handle, printed, until } = await start("wallpaper");
  try {
    expect(await value(handle, "Windows.Window1.layer_ != null")).toBe("true");
    handle.evaluate("Windows.Window1.detail()");
    await until(
      () =>
        printed.includes("detail-shown") &&
        system.windows().some((w) => w.getTitle() === "Window2"),
    );
    const detail = strictFixture(
      system.windows().find((w) => w.getTitle() === "Window2"),
      'expected system.windows().find((w) => w.getTitle() === "Window2")',
    );
    expect(detail.lifecycle).toBe("mounted");
    handle.evaluate("Windows.Window1.layer_.dispose()");
    await until(() => printed.includes("unloaded"));
    expect(await value(handle, "Windows.Window2.isVisible()")).toBe("true");
    expect(detail.lifecycle).toBe("mounted");
    expect(await value(handle, "Windows.Window1.isClosed()")).toBe("false");
    handle.evaluate('Windows.Window1.toggle(true, "reopened")');
    await until(() => printed.includes("reopened"));
    expect(await value(handle, "Windows.Window1.layer_.isVisible()")).toBe("true");
  } finally {
    handle.end();
  }
});
