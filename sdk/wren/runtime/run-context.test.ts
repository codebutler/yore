import { promiseFrom } from "../../std/promise.ts";
import { required as strictFixture } from "../../std/testing/required.ts";
import { attachHostServices } from "../../gui/internal/host-services.ts";
import {
  closeWindowPresentation,
  hasWindowPresentation,
} from "../../system/windows/internal/window-presentation-state.ts";
// Event failures retain their subscribed window after nested calls unwind.
import { afterAll, afterEach, beforeAll, expect, spyOn, test } from "bun:test";
import { bindAppRuntime } from "../../system/apps.ts";
import { createAppRuntime } from "../../system/apps/internal/app-runtime.ts";
import type { AppFactoryContext } from "../../system/apps/internal/app-registry-types.ts";
import { bindWindowMounts } from "../../system/windows/mount.ts";
import { createDesktopWindowMounts } from "../../system/windows/internal/browser-window-mounts.ts";
import { bindDesktopWindowSystem } from "../../system/windows/internal/desktop-window-binding.ts";
import { DesktopWindowSystem } from "../../system/windows/internal/desktop-window-system.ts";
import { environmentRootHost } from "../../system/windows/internal/semantic-window-mounts.ts";
import { addControl, setCode, setFormProp } from "./form-model.ts";
import {
  addForm,
  addUserControl,
  blankProject,
  replaceForm,
  type ProjectDoc,
} from "./project-model.ts";
import { startRun, type RunOutput } from "./runtime.ts";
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
      close: (win) => {
        if (hasWindowPresentation(win)) void closeWindowPresentation(win);
        else win.dispose();
      },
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
afterEach(() => {
  for (const window of system.windows()) window.dispose();
  host.scheduler.flush();
});

import { Button } from "../../gui/toolkit.ts";
import type { WidgetNode } from "../../gui/widget-kernel.ts";

function buttons(node: WidgetNode): Button[] {
  return [...(node instanceof Button ? [node] : []), ...node.childNodes.flatMap(buttons)];
}

function runProject(project: ProjectDoc, mode: "app" | "ide" = "app") {
  const printed: string[] = [];
  const output: RunOutput[] = [];
  const handle = startRun(
    project,
    {
      output: (e) => void output.push(e),
      print: (e) => void printed.push(e.text),
      state() {},
      diagnostics() {},
      showCode() {},
      code: () => "",
      projectName: () => "Context probe",
    },
    { app: "wrench-run", mode, title: "Context probe", path: "", placeKey: "context-probe" },
  );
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
  return { handle, printed, output, until };
}

function crossFormProject(fail: boolean): ProjectDoc {
  let p = addUserControl(addForm(blankProject(), "f_2").project, "u_probe").project;
  const unit = strictFixture(p.userControls[0], "expected p.userControls[0]");
  const part = setCode(
    setFormProp(unit.doc, "raises", [{ name: "Changed", params: [] }]),
    `class ${unit.doc.form.name} is UserControl {
  fire() { raise("Changed", {}) }
}`,
  );
  p = { ...p, userControls: [{ ...unit, doc: part }] };
  let main = addControl(strictFixture(p.forms[0], "expected p.forms[0]").doc, part.form.name, {
    id: "c_part",
    name: "part",
    rect: { x: 10, y: 10, width: 100, height: 50 },
  }).doc;
  main = {
    ...main,
    controls: main.controls.map((c) => ({ ...c, handlers: { Changed: "changed" } })),
  };
  main = setCode(
    main,
    `import "gui/toolkit" for Window
import "std/timers" for Timers
import "system/dialog" for Dialog
class Window1 is Window {
  Window_Load() { System.print("ready") }
  timerEnabled { _timer.enabled }
  changed(e) {
    System.print("handler-before")
    ${fail ? 'Fiber.abort("custom failure")' : '_timer = Timers.every(60000) { System.print("tick") }'}
    Dialog.alert("Owned by Main")
    System.print("handler-after")
  }
}`,
  );
  p = replaceForm(p, "f_1", main);
  const detail = addControl(strictFixture(p.forms[1], "expected p.forms[1]").doc, "Button", {
    id: "c_fire",
    name: "fire",
    rect: { x: 10, y: 10 },
  }).doc;
  p = replaceForm(
    p,
    "f_2",
    setCode(
      detail,
      `import "gui/toolkit" for Window
class Window2 is Window {
  Window_Load() { _main = Windows.Window1 }
  fire_Click() {
    System.print("caller-before")
    _main.part.fire()
    System.print("caller-after")
  }
  caught() { System.print(Fiber.new { _main.part.fire() }.try()) }
  timerEnabled { _main.timerEnabled }
}`,
    ),
  );
  return wireByName(p);
}

test("a cross-form custom raise waits synchronously, parents its dialog and owns its timer on the subscribing form", async () => {
  const run = runProject(crossFormProject(false));
  const presentations = spyOn(system, "presentTransient");
  try {
    await run.until(
      () =>
        run.printed.includes("ready") && system.windows().some((w) => w.getTitle() === "Window1"),
    );
    run.handle.evaluate("Windows.Window2.show()");
    await run.until(() => system.windows().some((w) => w.getTitle() === "Window2"));
    const main = strictFixture(
      system.windows().find((w) => w.getTitle() === "Window1"),
      'expected system.windows().find((w) => w.getTitle() === "Window1")',
    );
    const detail = strictFixture(
      system.windows().find((w) => w.getTitle() === "Window2"),
      'expected system.windows().find((w) => w.getTitle() === "Window2")',
    );
    strictFixture(buttons(detail)[0], "expected buttons(detail)[0]").activate();
    await run.until(() => presentations.mock.calls.length > 0);
    const [dialog, parent] = strictFixture(
      presentations.mock.calls.at(-1),
      "expected presentations.mock.calls.at(-1)",
    );
    expect(parent).toBe(main);
    expect(run.printed.filter((line) => /^(ready|caller-|handler-)/.test(line))).toEqual([
      "ready",
      "caller-before",
      "handler-before",
    ]);
    expect(buttons(dialog)).toHaveLength(1);
    strictFixture(buttons(dialog)[0], "expected buttons(dialog)[0]").activate();
    await run.until(() => run.printed.includes("caller-after"));
    expect(run.printed.filter((line) => /^(ready|caller-|handler-)/.test(line))).toEqual([
      "ready",
      "caller-before",
      "handler-before",
      "handler-after",
      "caller-after",
    ]);
    run.handle.evaluate("System.print(Windows.Window2.timerEnabled)");
    await run.until(() => run.printed.includes("true"));
    run.handle.evaluate("Windows.Window1.close()");
    await run.until(() => main.lifecycle === "disposed");
    expect(detail.lifecycle).toBe("mounted");
    run.handle.evaluate("System.print(Windows.Window2.timerEnabled)");
    await run.until(() => run.printed.includes("false"));
    expect(run.output.filter((e) => e.kind === "error")).toEqual([]);
  } finally {
    run.handle.end();
    presentations.mockRestore();
  }
});

test.each(["app", "ide"] as const)(
  "%s: a cross-form custom error is catchable and otherwise reports its original handler line and owner",
  async (mode) => {
    const run = runProject(crossFormProject(true), mode);
    const presentations = spyOn(system, "presentTransient");
    try {
      await run.until(
        () =>
          run.printed.includes("ready") && system.windows().some((w) => w.getTitle() === "Window1"),
      );
      run.handle.evaluate("Windows.Window2.show()");
      await run.until(() => system.windows().some((w) => w.getTitle() === "Window2"));
      run.handle.evaluate("Windows.Window2.caught()");
      await run.until(() => run.printed.includes("custom failure"));
      expect(run.output.filter((e) => e.kind === "error")).toEqual([]);
      expect(presentations.mock.calls).toHaveLength(0);
      const main = strictFixture(
        system.windows().find((w) => w.getTitle() === "Window1"),
        'expected system.windows().find((w) => w.getTitle() === "Window1")',
      );
      const detail = strictFixture(
        system.windows().find((w) => w.getTitle() === "Window2"),
        'expected system.windows().find((w) => w.getTitle() === "Window2")',
      );
      strictFixture(buttons(detail)[0], "expected buttons(detail)[0]").activate();
      await run.until(() => presentations.mock.calls.length > 0);
      expect(
        strictFixture(
          presentations.mock.calls.at(-1),
          "expected presentations.mock.calls.at(-1)",
        )[1],
      ).toBe(main);
      if (mode === "ide") {
        const sheet = strictFixture(
          presentations.mock.calls.at(-1),
          "expected presentations.mock.calls.at(-1)",
        )[0];
        strictFixture(buttons(sheet)[1], "expected buttons(sheet)[1]").activate();
        await run.until(() => run.output.some((e) => e.kind === "error"));
      }
      const errors = run.output.filter((e) => e.kind === "error");
      expect(errors).toHaveLength(1);
      expect(errors[0]).toMatchObject({ unit: "f_1", line: 9 });
      expect(strictFixture(errors[0], "expected errors[0]").text).toContain("custom failure");
      expect(run.printed).not.toContain("caller-after");
    } finally {
      run.handle.end();
      presentations.mockRestore();
    }
  },
);

test("a nested dialog event failure stays on Detail with the original user trace", async () => {
  let p = addForm(blankProject(), "f_2").project;
  p = replaceForm(
    p,
    "f_1",
    setCode(
      strictFixture(p.forms[0], "expected p.forms[0]").doc,
      `import "gui/toolkit" for Window
class Window1 is Window {
  Window_Load() { System.print("ready") }
  dialog() { Windows.Window2.showDialog() }
}`,
    ),
  );
  const detail = addControl(strictFixture(p.forms[1], "expected p.forms[1]").doc, "Button", {
    id: "c_fail",
    rect: { x: 10, y: 10 },
  });
  p = replaceForm(
    p,
    "f_2",
    setCode(
      detail.doc,
      `import "gui/toolkit" for Window
class Window2 is Window {
  Window_Load() { System.print("detail-ready") }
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
      () => printed.includes("ready") && system.windows().some((w) => w.getTitle() === "Window1"),
    );
    handle.evaluate("Windows.Window1.dialog()");
    await until(
      () =>
        printed.includes("detail-ready") &&
        system.windows().some((w) => w.getTitle() === "Window2"),
    );
    const detailWindow = strictFixture(
      system.windows().find((w) => w.getTitle() === "Window2"),
      'expected system.windows().find((w) => w.getTitle() === "Window2")',
    );
    strictFixture(buttons(detailWindow)[0], "expected buttons(detailWindow)[0]").activate();
    await until(() =>
      presentations.mock.calls.some(([win]) => win.getTitle().includes("Run-time error")),
    );
    const [errorWindow, parent] = strictFixture(
      presentations.mock.calls.find(([win]) => win.getTitle().includes("Run-time error")),
      'expected presentations.mock.calls.find(([win]) =>\n      win.getTitle().includes("Run-time error"),\n    )',
    );
    expect(parent).toBe(detailWindow);
    expect(errorWindow.lifecycle).toBe("mounted");
    const errors = output.filter((e) => e.kind === "error");
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({ unit: "f_2", line: 5 });
    expect(strictFixture(errors[0], "expected errors[0]").text).toContain("detail exploded");
  } finally {
    handle.end();
    presentations.mockRestore();
  }
});
