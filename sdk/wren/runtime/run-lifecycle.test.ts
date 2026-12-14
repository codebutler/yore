import { captureMethod } from "./testing/capture-method.ts";
import { rejects } from "node:assert/strict";
import { windowSystem } from "../../gui/internal/widgets/window.ts";
import { promiseFrom } from "../../std/promise.ts";
import { required as strictFixture } from "../../std/testing/required.ts";
import { fixturePromise } from "../../std/testing/promise.ts";
// A form's lifecycle on the real run host (runtime.ts, real windows on a
// recorded desktop): inside its own Unload — and in another form's code
// while that Unload runs — `Windows.X` is still the closing form, never a
// fresh copy that would load; once its Unload has run, it is a fresh one.

import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { bindAppRuntime } from "../../system/apps.ts";
import { createAppRuntime } from "../../system/apps/internal/app-runtime.ts";
import type { AppFactoryContext } from "../../system/apps/internal/app-registry-types.ts";
import { bindWindowMounts } from "../../system/windows/mount.ts";
import { createDesktopWindowMounts } from "../../system/windows/internal/browser-window-mounts.ts";
import { bindDesktopWindowSystem } from "../../system/windows/internal/desktop-window-binding.ts";
import { DesktopWindowSystem } from "../../system/windows/internal/desktop-window-system.ts";
import { environmentRootHost } from "../../system/windows/internal/semantic-window-mounts.ts";
import { addControl, setCode } from "./form-model.ts";
import {
  addForm,
  blankProject,
  codeOnlyProject,
  replaceForm,
  setModuleCode,
  type ProjectDoc,
} from "./project-model.ts";
import { startRun, type RunCallbacks, type RunOutput, type RunHandle } from "./runtime.ts";
import { wireByName } from "./test-wiring.ts";
import { recordingWindowEnvironment } from "../../gui/test-environment.ts";
import { installDesktopEnvironment } from "../../system/environment/internal/ui-environment.ts";
import { startProgramHost } from "./testing/program-host.ts";
import { ProgramSession } from "./program-session.ts";
import { deliverIntent } from "../../system/program/internal/program.ts";
import { until as awaitUntil } from "../test-vm.ts";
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

test("last-window close ends desktop and sandbox program-owned subscriptions alike", async () => {
  const p = setModuleCode(
    codeOnlyProject(),
    "m_main",
    `import "gui/toolkit" for Window
import "system/program" for Program
class Main {
  static run() {
    Program.onLaunch { System.print("late launch") }
    Window.new().title("Only window").show()
    System.print("ready")
  }
}`,
  );
  const sessions: ProgramSession[] = [];
  // Capture once; the spy below applies it to the actual session receiver.
  const open = captureMethod(ProgramSession.prototype, "open");
  const watching = spyOn(ProgramSession.prototype, "open").mockImplementation(function (
    this: ProgramSession,
    ...args: Parameters<typeof open>
  ) {
    sessions.push(this);
    return open.apply(this, args);
  });
  const printed: string[] = [];
  const output: RunOutput[] = [];
  const desktop = startRun(
    p,
    {
      output: (e) => void output.push(e),
      print: (e) => void printed.push(e.text),
      state() {},
      diagnostics() {},
      showCode() {},
      code: () => "",
      projectName: () => "End probe",
    },
    { app: "wrench-run", mode: "app", title: "End probe", path: "", placeKey: "end-probe" },
  );
  let sandbox: Awaited<ReturnType<typeof startProgramHost>> | undefined;
  try {
    await awaitUntil(() => {
      host.scheduler.flush();
      return printed.includes("ready") && desktop.windows().length === 1;
    }, "desktop startup");
    const desktopOwner = strictFixture(sessions[0], "expected sessions[0]");
    windowSystem(
      strictFixture(desktop.windows()[0], "expected desktop.windows()[0]"),
    ).pressCloseBox();
    await awaitUntil(() => {
      host.scheduler.flush();
      return desktop.state() === "ended";
    }, "desktop automatic End");
    await desktop.ended;
    expect(desktopOwner.signal.aborted).toBe(true);
    deliverIntent(desktopOwner.program, { kind: "launch" });
    expect(printed).toEqual(["ready"]);
    expect(output.filter((e) => e.kind === "error")).toEqual([]);
    sandbox = await startProgramHost(p, { thread: "main", endWhenClosed: true });
    const sandboxOwner = strictFixture(sessions[1], "expected sessions[1]");
    expect(await sandbox.closeWindow(0)).toBe(0);
    expect(sandbox.hasEnded()).toBe(true);
    expect(sandboxOwner.signal.aborted).toBe(true);
    deliverIntent(sandboxOwner.program, { kind: "launch" });
    expect(await sandbox.settled()).toBe(0);
    expect(sandbox.vm.output()).toBe("ready\n");
  } finally {
    watching.mockRestore();
    desktop.end();
    await desktop.ended;
    await sandbox?.dispose();
  }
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
async function run(
  p: ProjectDoc,
  line: string | ((handle: RunHandle) => void),
  until: string,
): Promise<string[]> {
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
    await pump(() => printed.includes("ready") && handle.windows().length > 0, "ready");
    if (typeof line === "string") handle.evaluate(line);
    else line(handle);
    await pump(() => printed.includes(until), `printed ${until}`);
    return printed.filter((s) => s !== "ready" && s !== line);
  } finally {
    handle.end();
    await handle.ended;
  }
}

test("shared preparation preserves desktop diagnostics and sandbox error attribution", async () => {
  for (const sample of [
    { code: "// missing\nclass Other {}", line: 1, message: "code has no class Window1" },
    { code: "// wrong base\nclass Window1 {}", line: 2, message: "class must be declared" },
    {
      code: 'import "gui/toolkit" for Window\nclass Window1 is Window {\n  bad() { var = 1 }\n}\n',
      line: 3,
      message: "Expected expression",
    },
    {
      code: 'import "gui/toolkit" for Window\nimport"/Missing.wrench" for Missing\nclass Window1 is Window {}\n',
      line: 2,
      message: "Missing.wrench",
    },
  ]) {
    const base = blankProject();
    const p = replaceForm(
      base,
      "f_1",
      setCode(strictFixture(base.forms[0], "expected base.forms[0]").doc, sample.code),
    );
    const diagnostics: { unit: string; line: number; message: string }[] = [];
    const shown: [string, number][] = [];
    const handle = startRun(
      p,
      {
        output() {},
        print() {},
        state() {},
        diagnostics: (items) => diagnostics.push(...items),
        showCode: (unit, line) => shown.push([unit, line]),
        code: () => "",
        projectName: () => "Source probe",
      },
      {
        app: "wrench-run",
        mode: "ide",
        title: "Source probe",
        path: "",
        placeKey: "probe",
        readLibrary: () => promiseFrom(() => null),
      },
    );
    try {
      await handle.ended;
      expect(diagnostics).toHaveLength(1);
      expect(diagnostics[0]).toMatchObject({ unit: "f_1", line: sample.line });
      expect(strictFixture(diagnostics[0], "expected diagnostics[0]").message).toContain(
        sample.message,
      );
      // Only a VM compile error opens the source editor automatically.
      expect(shown).toEqual(sample.message === "Expected expression" ? [["f_1", 3]] : []);
      // The test API continues to reject; it does not emit IDE callbacks.
      await rejects(
        startProgramHost(p),
        (error: unknown) => error instanceof Error && error.message.includes(sample.message),
      );
    } finally {
      handle.end();
      await handle.ended;
    }
  }
}, 20000);

describe("Windows.X while its form closes", () => {
  test("a form shown by another form keeps its own lifetime when the caller closes", async () => {
    const printed = await run(
      project(
        `import "gui/toolkit" for Window
import "gui/commands" for Command
class Window1 is Window {
  Window_Load() {
    var command = Command.new("probe", "Probe")
    command.onRun { probe() }
    addCommand(command)
    System.print("ready")
  }
  probe() {
    Windows.Window2.show()
    Windows.Window2.hide()
    Windows.Window2.show()
    close()
    System.print("caller closed")
    Windows.Window2.probe()
  }
}
`,
        `import "gui/toolkit" for Window
class Window2 is Window {
  Window_Load() { System.print("detail loaded") }
  Window_Unload() { System.print("detail unloaded") }
  probe() {
    System.print("detail visible %(isVisible())")
    close()
    System.print("done")
  }
}
`,
      ),
      (handle) =>
        strictFixture(
          strictFixture(handle.windows()[0], "expected handle.windows()[0]").command("probe"),
          'expected handle.windows()[0]!.command("probe")',
        ).run(),
      "done",
    );
    expect(printed).toEqual([
      "detail loaded",
      "caller closed",
      "detail visible true",
      "detail unloaded",
      "done",
    ]);
  });

  test("its own Unload and another form's code see the closing form; then a fresh one", async () => {
    const printed = await run(
      project(
        `import "gui/toolkit" for Window
class Window1 is Window {
  Window_Load() { System.print("ready") }
  peek() { System.print("peek %(Windows.Window2.isClosed())") }
  probe() {
    Windows.Window2.show()
    Windows.Window2.close()
    System.print("closed")
    Windows.Window2.show()
    System.print("done")
  }
}
`,
        `import "gui/toolkit" for Window
import "std/time" for Time
var Loads = 0
class Window2 is Window {
  Window_Load() {
    Loads = Loads + 1
    System.print("load %(Loads)")
  }
  Window_Unload() {
    System.print("same %(Object.same(Windows.Window2, this))")
    Windows.Window2.button1.text = "bye"
    Time.sleep(30)
    Windows.Window1.peek()
  }
}
`,
      ),
      "Windows.Window1.probe()",
      "done",
    );
    expect(printed).toEqual(["load 1", "same true", "peek true", "closed", "load 2", "done"]);
  });
});
