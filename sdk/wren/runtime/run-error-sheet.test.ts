// The Run-time error sheet's hold on a run: the run waits while the sheet is
// up, Continue with nothing left open ends it, and a made app (which has no
// Output) shows the first failed one-way post at each place on the sheet.
import { promiseFrom } from "../../std/promise.ts";
import { required as strictFixture } from "../../std/testing/required.ts";
import { attachHostServices } from "../../gui/internal/host-services.ts";
import { widgetKernel } from "../../gui/internal/widget-kernel-access.ts";
import {
  closeWindowPresentation,
  hasWindowPresentation,
} from "../../system/windows/internal/window-presentation-state.ts";
import { afterAll, afterEach, beforeAll, expect, spyOn, test } from "bun:test";
import { bindAppRuntime } from "../../system/apps.ts";
import { createAppRuntime } from "../../system/apps/internal/app-runtime.ts";
import type { AppFactoryContext } from "../../system/apps/internal/app-registry-types.ts";
import { bindWindowMounts } from "../../system/windows/mount.ts";
import { createDesktopWindowMounts } from "../../system/windows/internal/browser-window-mounts.ts";
import { bindDesktopWindowSystem } from "../../system/windows/internal/desktop-window-binding.ts";
import { DesktopWindowSystem } from "../../system/windows/internal/desktop-window-system.ts";
import { environmentRootHost } from "../../system/windows/internal/semantic-window-mounts.ts";
import { addControl, setCode } from "./form-model.ts";
import { blankProject, replaceForm, type ProjectDoc } from "./project-model.ts";
import { startRun, type RunOutput } from "./runtime.ts";
import { wireByName } from "./test-wiring.ts";
import { recordingWindowEnvironment } from "../../gui/test-environment.ts";
import { installDesktopEnvironment } from "../../system/environment/internal/ui-environment.ts";
import { bindTestStorage } from "../../platform/storage-test-fixture.ts";
import { Button, type Window } from "../../gui/toolkit.ts";
import type { WidgetNode } from "../../gui/widget-kernel.ts";
import { windowSystem } from "../../gui/internal/window-system.ts";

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

function buttons(node: WidgetNode): Button[] {
  return [...(node instanceof Button ? [node] : []), ...node.childNodes.flatMap(buttons)];
}

/** The button labelled `label` in `win`. */
function button(win: WidgetNode, label: string): Button {
  return strictFixture(
    buttons(win).find((b) => widgetKernel(b).state.content.text === label),
    `expected a ${label} button`,
  );
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 10));

/** Run `p` as `mode`; what it printed and output, and its error sheets. */
function runProject(p: ProjectDoc, mode: "app" | "ide") {
  const printed: string[] = [];
  const output: RunOutput[] = [];
  const presentations = spyOn(system, "register");
  const handle = startRun(
    p,
    {
      output: (e) => void output.push(e),
      print: (e) => void printed.push(e.text),
      state() {},
      diagnostics() {},
      showCode() {},
      code: () => "",
      projectName: () => "Sheet probe",
    },
    { app: "wrench-run", mode, title: "Sheet probe", path: "", placeKey: "sheet-probe" },
  );
  /** The error sheets shown so far. */
  const sheets = (): Window[] =>
    presentations.mock.calls
      .map(([win]) => win)
      .filter((win) => win.getTitle().includes("Run-time error"));
  const until = async (ready: () => boolean, what: string) => {
    for (let i = 0; i < 300 && !ready(); i++) {
      await tick();
      host.scheduler.flush();
    }
    if (!ready())
      throw new Error(
        `${what}: ${JSON.stringify({ printed, output, windows: system.windows().map((w) => w.getTitle()) })}`,
      );
  };
  /** Let the run go on for `ms` with nothing asked of it. */
  const settle = async (ms: number) => {
    for (let waited = 0; waited < ms; waited += 10) {
      await tick();
      host.scheduler.flush();
    }
  };
  const window1 = () => system.windows().find((w) => w.getTitle() === "Window1");
  const form = () => strictFixture(window1(), "expected the Window1 window");
  /** The form's Load has run and its window is shown, which comes after. */
  const opened = () => until(() => printed.includes("ready") && !!window1(), "the form");
  const stop = async () => {
    presentations.mockRestore();
    handle.end();
    await handle.ended;
  };
  return { handle, printed, output, sheets, until, settle, form, opened, stop };
}

/** A form whose Load fails: nothing of the program is left open. */
function failingLoad(): ProjectDoc {
  const p = blankProject();
  return wireByName(
    replaceForm(
      p,
      "f_1",
      setCode(
        strictFixture(p.forms[0], "expected the first form").doc,
        `import "gui/toolkit" for Window
class Window1 is Window {
  Window_Load() {
    Fiber.abort("Load failed on purpose")
  }
}`,
      ),
    ),
  );
}

test("a run waits while its Run-time error sheet is open", async () => {
  const run = runProject(failingLoad(), "app");
  try {
    await run.until(() => run.sheets().length === 1, "the Load error sheet");
    // The failed Load left no form, but the sheet still waits for its
    // answer: the run has not ended under it.
    await run.settle(500);
    expect(run.handle.state()).toBe("running");
    expect(strictFixture(run.sheets()[0], "expected the sheet").lifecycle).toBe("mounted");
  } finally {
    await run.stop();
  }
});

test("a failing Load shows one sheet, its own error; answering it ends the run", async () => {
  const run = runProject(failingLoad(), "app");
  try {
    await run.until(() => run.sheets().length === 1, "the Load error sheet");
    const sheet = strictFixture(run.sheets()[0], "expected the sheet");
    button(sheet, "Continue").activate();
    // The startup show's own "Load failed" is that same failure: no second
    // sheet, and with nothing open the run ends.
    await run.until(() => run.handle.state() === "ended", "the run ending on Continue");
    expect(run.sheets()).toHaveLength(1);
  } finally {
    await run.stop();
  }
});

/** A form whose Unload fails: closing it leaves nothing of the program open,
 *  with its error sheet up. */
function failingUnload(): ProjectDoc {
  const p = blankProject();
  return wireByName(
    replaceForm(
      p,
      "f_1",
      setCode(
        strictFixture(p.forms[0], "expected the first form").doc,
        `import "gui/toolkit" for Window
class Window1 is Window {
  Window_Load() { System.print("ready") }
  Window_Unload() {
    Fiber.abort("Unload failed on purpose")
  }
}`,
      ),
    ),
  );
}

test("Continue on a program with nothing open ends it", async () => {
  const run = runProject(failingUnload(), "app");
  try {
    await run.opened();
    windowSystem(run.form()).pressCloseBox();
    await run.until(() => run.sheets().length === 1, "the Unload error sheet");
    // The form is gone; the run waits for the sheet's answer.
    await run.settle(300);
    expect(run.handle.state()).toBe("running");
    button(strictFixture(run.sheets()[0], "expected the sheet"), "Continue").activate();
    await run.until(() => run.handle.state() === "ended", "the run ending on Continue");
  } finally {
    await run.stop();
  }
});

/** A form with two buttons whose Click each makes a failed one-way post
 *  (a widget made its own child), at two different lines. */
function failingPosts(): ProjectDoc {
  let p = blankProject();
  let doc = strictFixture(p.forms[0], "expected the first form").doc;
  doc = addControl(doc, "Button", {
    id: "c_again",
    name: "again",
    rect: { x: 10, y: 10 },
  }).doc;
  doc = addControl(doc, "Button", {
    id: "c_other",
    name: "other",
    rect: { x: 10, y: 50 },
  }).doc;
  doc = setCode(
    doc,
    `import "gui/toolkit" for Box, Window
class Window1 is Window {
  Window_Load() { System.print("ready") }
  again_Click() {
    var b = Box.new()
    b.child(b)
    System.print("again went on")
  }
  other_Click() {
    var c = Box.new()
    c.child(c)
    System.print("other went on")
  }
}`,
  );
  p = replaceForm(p, "f_1", doc);
  return wireByName(p);
}

test("a made app's first failed post at a place opens the sheet; the second there does not", async () => {
  const run = runProject(failingPosts(), "app");
  try {
    await run.opened();
    const again = buttons(run.form())[0];
    const other = buttons(run.form())[1];
    strictFixture(again, "expected the again button").activate();
    await run.until(() => run.sheets().length === 1, "the first failed post's sheet");
    // The post failed; the code that made it went on.
    expect(run.printed).toContain("again went on");
    const sheet = strictFixture(run.sheets()[0], "expected the sheet");
    expect(buttons(sheet).map((b) => widgetKernel(b).state.content.text)).toContain("Continue");
    button(sheet, "Continue").activate();
    await run.until(() => sheet.lifecycle !== "mounted", "the sheet closing");
    expect(run.handle.state()).toBe("running");
    // The same failure at the same place: counted, no second sheet.
    strictFixture(again, "expected the again button").activate();
    await run.until(
      () => run.printed.filter((line) => line === "again went on").length === 2,
      "the second click",
    );
    await run.settle(500);
    expect(run.sheets()).toHaveLength(1);
    // A failure at another place is its own first: a sheet (the control).
    strictFixture(other, "expected the other button").activate();
    await run.until(() => run.sheets().length === 2, "the other place's sheet");
  } finally {
    await run.stop();
  }
});

test("in the IDE a failed post is an Output line, never the sheet", async () => {
  const run = runProject(failingPosts(), "ide");
  try {
    await run.opened();
    strictFixture(buttons(run.form())[0], "expected the again button").activate();
    await run.until(
      () => run.output.some((e) => e.kind === "error" && e.text.includes("widget cycle")),
      "the Output line",
    );
    await run.settle(300);
    expect(run.sheets()).toEqual([]);
  } finally {
    await run.stop();
  }
});
