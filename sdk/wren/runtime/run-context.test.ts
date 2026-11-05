import { attachHostServices } from "../../gui/internal/host-services.ts";
import { closeWindowPresentation } from "../../system/windows/internal/window-presentation-state.ts";
// Event failures retain their subscribed window after nested calls unwind.
import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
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
import { startRun, type RunOutput } from "./runtime.ts";
import { wireByName } from "./test-wiring.ts";
import { recordingWindowEnvironment } from "../../gui/test-environment.ts";
import { installDesktopEnvironment } from "../../system/environment/internal/ui-environment.ts";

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
        windows: { showHideMilliseconds: 0, close: async () => true },
        // The run's process record only: nothing here launches an app.
        createFactoryContext: (scope) => ({ appId: scope.appId }) as AppFactoryContext,
        loadDevelopmentHost: async () => {
          throw new Error("No development host");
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
    () => mounts.dispose(),
    () => system.dispose(),
  );
});
afterAll(() => {
  for (const release of releases.reverse()) release();
});

import { Button } from "../../gui/toolkit.ts";
import type { WidgetNode } from "../../gui/widget-kernel.ts";

function buttons(node: WidgetNode): Button[] {
  return [...(node instanceof Button ? [node] : []), ...node.childNodes.flatMap(buttons)];
}

test("a nested dialog event failure stays on Detail with the original user trace", async () => {
  let p = addForm(blankProject(), "f_2").project;
  p = replaceForm(
    p,
    "f_1",
    setCode(
      p.forms[0]!.doc,
      `import "gui/form" for Form
class Form1 is Form {
  Form_Load() { System.print("ready") }
  dialog() { Forms.Form2.showDialog() }
}`,
    ),
  );
  const detail = addControl(p.forms[1]!.doc, "Button", { id: "c_fail", rect: { x: 10, y: 10 } });
  p = replaceForm(
    p,
    "f_2",
    setCode(
      detail.doc,
      `import "gui/form" for Form
class Form2 is Form {
  Form_Load() { System.print("detail-ready") }
  button1_Click() {
    Fiber.abort("detail exploded")
  }
}`,
    ),
  );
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
      projectName: () => "Context probe",
    },
    { app: "wrench-run", mode: "app", title: "Context probe", path: "", placeKey: "context-probe" },
  );
  const presentations = spyOn(system, "presentTransient");
  const until = async (ready: () => boolean) => {
    for (let i = 0; i < 300 && !ready(); i++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
      host.scheduler.flush();
    }
    if (!ready())
      throw new Error(
        JSON.stringify({ printed, output, windows: system.windows().map((w) => w.getTitle()) }),
      );
  };
  try {
    await until(
      () => printed.includes("ready") && system.windows().some((w) => w.getTitle() === "Form1"),
    );
    handle.evaluate("Forms.Form1.dialog()");
    await until(
      () =>
        printed.includes("detail-ready") && system.windows().some((w) => w.getTitle() === "Form2"),
    );
    const detailWindow = system.windows().find((w) => w.getTitle() === "Form2")!;
    buttons(detailWindow)[0]!.activate();
    await until(() =>
      presentations.mock.calls.some(([win]) => win.getTitle()?.includes("Run-time error") === true),
    );
    const [errorWindow, parent] = presentations.mock.calls.find(([win]) =>
      win.getTitle()?.includes("Run-time error"),
    )!;
    expect(parent).toBe(detailWindow);
    expect(errorWindow.lifecycle).toBe("mounted");
    const errors = output.filter((e) => e.kind === "error");
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({ unit: "f_2", line: 5 });
    expect(errors[0]!.text).toContain("detail exploded");
  } finally {
    handle.end();
    presentations.mockRestore();
  }
});
