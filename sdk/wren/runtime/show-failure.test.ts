import { fixturePromise } from "../../std/testing/promise.ts";
// A show that fails on the real run host (runtime.ts, not the headless
// harness, whose show is a flag): a form whose Load failed has a closed
// toolkit Form, so it is closed and its next show is a fresh copy; a show
// refused for another reason (a dialog of a form already loaded) leaves the
// form as it was.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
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
import { startRun, type RunCallbacks, type RunOutput } from "./runtime.ts";
import { wireByName } from "./test-wiring.ts";
import { recordingWindowEnvironment } from "../../gui/test-environment.ts";
import { installDesktopEnvironment } from "../../system/environment/internal/ui-environment.ts";
import { bindTestStorage } from "../../platform/storage-test-fixture.ts";

// App state reads need storage; a test realm binds none of its own.
let releaseStorage = () => {};
beforeAll(() => {
  releaseStorage = bindTestStorage(new Map());
});
afterAll(() => {
  releaseStorage();
});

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
        // The run's process record only: nothing here launches an app.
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

function project(code1: string, code2: string): ProjectDoc {
  let p = blankProject();
  p = addForm(p, "f_2").project;
  p = replaceForm(p, "f_1", setCode(p.forms[0].doc, code1));
  const two = addControl(p.forms[1].doc, "Button", { rect: { x: 10, y: 10 }, id: "c_2" });
  p = replaceForm(p, "f_2", setCode(two.doc, code2));
  return wireByName(p);
}

/** Run `p`, then `line` once Window1 is up; what the run printed by `until`. */
async function run(p: ProjectDoc, line: string, until: string): Promise<string[]> {
  const printed: string[] = [];
  const output: RunOutput[] = [];
  let state = "";
  const cb: RunCallbacks = {
    output: (e) => void output.push(e),
    print: (e) => void printed.push(e.text),
    state: (s) => void (state = s),
    diagnostics: () => {},
    showCode: () => {},
    code: () => "",
    projectName: () => "Probe",
  };
  const handle = startRun(p, cb, {
    app: "wrench-run",
    mode: "ide",
    title: "Probe",
    path: "",
    placeKey: "probe",
  });
  const pump = async (done: () => boolean, what: string) => {
    for (let i = 0; i < 300 && !done(); i++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
      host.scheduler.flush();
    }
    if (!done()) throw new Error(`never ${what}: ${JSON.stringify({ state, printed, output })}`);
  };
  try {
    await pump(() => printed.includes("ready"), "ready");
    handle.evaluate(line);
    await pump(() => printed.includes(until), `printed ${until}`);
    return printed.filter((s) => s !== "ready" && s !== line);
  } finally {
    handle.end();
  }
}

describe("a show that fails", () => {
  test("a form whose toolkit Load failed is closed: the next show loads a fresh copy", async () => {
    const printed = await run(
      project(
        `import "gui/toolkit" for Window
class Window1 is Window {
  Window_Load() { System.print("ready") }
  probe() {
    var first = Fiber.new { Windows.Window2.show() }
    first.try()
    System.print("first failed: %(first.error != null)")
    Windows.Window2.show()
    System.print("second")
  }
}
`,
        `import "gui/toolkit" for Window
var Loads = 0
class Window2 is Window {
  Window_Load() {
    Loads = Loads + 1
    System.print("load %(Loads)")
    if (Loads == 1) Fiber.abort("boom")
  }
}
`,
      ),
      "Windows.Window1.probe()",
      "second",
    );
    expect(printed).toEqual(["load 1", "first failed: true", "load 2", "second"]);
  });

  test("a show refused for another reason leaves the form loaded", async () => {
    const printed = await run(
      project(
        `import "gui/toolkit" for Window
class Window1 is Window {
  Window_Load() { System.print("ready") }
  probe() {
    Windows.Window2.show()
    var asking = Fiber.new { Windows.Window2.showDialog() }
    asking.try()
    System.print(asking.error)
    System.print("visible %(Windows.Window2.visible)")
    System.print("done")
  }
}
`,
        `import "gui/toolkit" for Window
class Window2 is Window {
  Window_Unload() { System.print("unload") }
}
`,
      ),
      "Windows.Window1.probe()",
      "done",
    );
    expect(printed.some((line) => line.includes("already loaded"))).toBe(true);
    expect(printed).not.toContain("unload");
    expect(printed).toContain("visible true");
  });
});
