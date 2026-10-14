import { describe, expect, test } from "bun:test";
import { addControl, setCode } from "../form-model.ts";
import { blankProject, replaceForm } from "../project-model.ts";
import { wireByName } from "../test-wiring.ts";
import { startProgramHost } from "./program-host.ts";
import { createFakes } from "./fakes.ts";
import { Button } from "../../../gui/toolkit.ts";
import { Window } from "../../../gui/internal/widgets/window.ts";
import {
  setWindowPresenter,
  windowPresenter,
  type WindowShowRequest,
} from "../../../gui/internal/window-presenter.ts";

// `go_Click` / `Form_Click` are wired by name (test-wiring.ts), as the
// runtime's own tests do.
function project() {
  const p = blankProject();
  let doc = addControl(p.forms[0]!.doc, "Button", {
    rect: { x: 10, y: 10, width: 80, height: 24 },
    id: "c_b",
    name: "go",
  }).doc;
  doc = setCode(
    doc,
    `import "gui/form" for Form
import "system/dialog" for Dialog
import "std/time" for Date
class Form1 is Form {
  go_Click() { Dialog.alert("now %(Date.now().year)") }
}
`,
  );
  return wireByName(replaceForm(p, "f_1", doc));
}

describe("startProgramHost", () => {
  test("boots on a worker VM with a watchdog and shared fakes; close() unloads the form", async () => {
    const fakes = createFakes();
    fakes.clock.set(Date.UTC(2030, 5, 1));
    const host = await startProgramHost(project(), {
      fakes,
      thread: "worker",
      watchdog: { budgetMs: 2000, onNotResponding: (c) => c.end() },
    });
    expect(host.shown()).toEqual(["Form1"]);
    expect(host.startupForm()).toBe("Form1");
    const formId = host.formId("Form1");
    expect(host.controlId("go", formId)).toBe("c_b");
    expect(host.controlId("nope", formId)).toBeNull();
    expect(host.widget("c_b")).toBeInstanceOf(Button);
    expect(host.focusedControl()).toBeNull();
    expect(await host.click("go")).toBe(0);
    expect(fakes.dialogs.shown()).toEqual(["now 2030"]);
    expect(host.focusedControl()).toBe("go");
    // By id too: the control's name is what is recorded.
    expect(await host.fire("c_b", "Click")).toBe(0);
    expect(host.focusedControl()).toBe("go");
    expect(await host.close()).toBe(0);
    expect(host.shown()).toEqual([]);
    expect(host.loaded()).toEqual([]);
    expect(await host.showForm("Form1")).toBe(0);
    expect(host.shown()).toEqual(["Form1"]);
    expect(await host.settled()).toBe(0);
    await host.dispose();
  });

  test("a handler that never yields is ended by the watchdog and reported as the interpret's failure", async () => {
    const p = wireByName(
      replaceForm(
        blankProject(),
        "f_1",
        setCode(
          blankProject().forms[0]!.doc,
          `import "gui/form" for Form
class Form1 is Form {
  Form_Click() {
    while (true) {}
  }
}
`,
        ),
      ),
    );
    const host = await startProgramHost(p, {
      thread: "worker",
      watchdog: { budgetMs: 300, onNotResponding: (c) => c.end() },
    });
    expect(await host.fire("Form", "Click")).not.toBe(0);
    await host.dispose();
  }, 10000);

  test("a project that fails to start leaves no presenter, timer host or VM behind", async () => {
    const page = { present() {} };
    const before = windowPresenter();
    const undo = setWindowPresenter(page);
    try {
      const fakes = createFakes();
      const p = wireByName(
        replaceForm(
          blankProject(),
          "f_1",
          setCode(
            blankProject().forms[0]!.doc,
            `import "gui/form" for Form
import "std/timers" for Timers
class Form1 is Form {
  Form_Load() {
    Timers.after(10) { System.print("late") }
    Fiber.abort("no")
  }
}
`,
          ),
        ),
      );
      await expect(startProgramHost(p, { fakes })).rejects.toThrow("start failed");
      expect(windowPresenter()).toBe(page);
      // The timer the Load armed went with the host.
      expect(fakes.timers.list()).toEqual([]);
      const broken = replaceForm(
        blankProject(),
        "f_1",
        setCode(blankProject().forms[0]!.doc, "class Form1 is {"),
      );
      await expect(startProgramHost(broken, { fakes })).rejects.toThrow("did not compile");
      expect(windowPresenter()).toBe(page);
    } finally {
      undo();
      if (before) setWindowPresenter(before);
    }
  });

  test("windows of other programs reach the page's presenter; dispose puts it back", async () => {
    const seen: WindowShowRequest[] = [];
    const page = {
      present(_win: Window, request: WindowShowRequest) {
        seen.push(request);
      },
    };
    const before = windowPresenter();
    const undo = setWindowPresenter(page);
    try {
      const p = wireByName(
        replaceForm(
          blankProject(),
          "f_1",
          setCode(
            blankProject().forms[0]!.doc,
            `import "gui/form" for Form
import "gui/toolkit" for Window
class Form1 is Form {
  Form_Click() { Window.new().title("Mine").show() }
}
`,
          ),
        ),
      );
      const host = await startProgramHost(p);
      expect(windowPresenter()).not.toBe(page);
      // Another program's window goes to the page.
      new Window().title("Theirs").show(null, undefined, undefined, { app: "other" });
      expect(seen.map((r) => r.title)).toEqual(["Theirs"]);
      // The program's own is the host's.
      expect(await host.fire("Form", "Click")).toBe(0);
      expect(host.windows.map((w) => w.request.title)).toEqual(["Mine"]);
      expect(seen.map((r) => r.title)).toEqual(["Theirs"]);
      await host.dispose();
      expect(windowPresenter()).toBe(page);
    } finally {
      undo();
      if (before) setWindowPresenter(before);
    }
  });

  test("hosts that end out of order never leave an ended host's presenter installed", async () => {
    const page = { present() {} };
    const before = windowPresenter();
    const undo = setWindowPresenter(page);
    try {
      const first = await startProgramHost(project());
      const second = await startProgramHost(project());
      // The first ends while the second (which saved the first's) still runs.
      await first.dispose();
      expect(windowPresenter()).not.toBe(page);
      await second.dispose();
      expect(windowPresenter()).toBe(page);
    } finally {
      undo();
      if (before) setWindowPresenter(before);
    }
  });

  test("an abort ends a host whose startup is parked, and one already running", async () => {
    const page = { present() {} };
    const before = windowPresenter();
    const undo = setWindowPresenter(page);
    try {
      const fakes = createFakes({ apps: () => new Promise(() => {}) });
      const parked = wireByName(
        replaceForm(
          blankProject(),
          "f_1",
          setCode(
            blankProject().forms[0]!.doc,
            `import "gui/form" for Form
import "std/timers" for Timers
import "system/scripting/apps" for Apps
class Form1 is Form {
  Form_Load() {
    Timers.after(10) { System.print("late") }
    Apps.tell("never", "answers", null)
  }
}
`,
          ),
        ),
      );
      const lifetime = new AbortController();
      // On a worker, as the runner boots it: disposing a main-thread VM
      // parked in a host call does not free the page's main-thread Wren.
      const booting = startProgramHost(parked, {
        fakes,
        signal: lifetime.signal,
        thread: "worker",
      });
      let settled = false;
      void booting.catch(() => {}).finally(() => (settled = true));
      await new Promise((resolve) => setTimeout(resolve, 500));
      // Still parked in the Load's host call.
      expect(settled).toBe(false);
      expect(windowPresenter()).not.toBe(page);
      lifetime.abort();
      await expect(booting).rejects.toThrow("the program was ended before it started");
      expect(windowPresenter()).toBe(page);
      // Its timer and its timer host went with it: a timer made now is no form's.
      expect(fakes.timers.list()).toEqual([]);
      fakes.timers.make("after", 10, null);
      expect(fakes.timers.list()[0]!.formId).toBeNull();

      // Aborted before it starts: nothing is put in place.
      const early = new AbortController();
      early.abort();
      await expect(startProgramHost(project(), { signal: early.signal })).rejects.toThrow(
        "the program was ended before it started",
      );
      expect(windowPresenter()).toBe(page);

      // Running: the abort disposes it.
      const running = new AbortController();
      const host = await startProgramHost(project(), { signal: running.signal });
      expect(host.shown()).toEqual(["Form1"]);
      running.abort();
      await host.dispose();
      expect(windowPresenter()).toBe(page);
    } finally {
      undo();
      if (before) setWindowPresenter(before);
    }
  }, 10000);
});
