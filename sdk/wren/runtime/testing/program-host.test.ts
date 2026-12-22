import { required as requireFixture } from "../../../std/testing/required.ts";
import { heldClock } from "../../held-clock.ts";
import { describe, expect, test } from "bun:test";
import { addControl, setBind, setCode, setFormProp } from "../form-model.ts";
import { addForm, addUserControl, blankProject, replaceForm } from "../project-model.ts";
import { wireByName } from "../test-wiring.ts";
import { startProgramHost } from "./program-host.ts";
import { createFakes } from "./fakes.ts";
import { Button } from "../../../gui/toolkit.ts";
import { Window } from "../../../gui/internal/widgets/window.ts";
import { recordingEnvironment } from "../../../gui/test-environment.ts";
import { installDesktopEnvironment } from "../../../system/environment/internal/ui-environment.ts";
import { widgetKernel } from "../../../gui/internal/widget-kernel-access.ts";
import { installSpiedDesktop } from "./spied-desktop.ts";
import { UiEnvironment } from "../../../platform/ui-environment.ts";
import { WATCHDOG_MESSAGE } from "../../index.ts";

// `go_Click` / `Window_Click` are wired by name (test-wiring.ts), as the
// runtime's own tests do.
const FORM_CODE = `import "gui/toolkit" for Window
class Window1 is Window {
}
`;

function project() {
  const p = blankProject();
  let doc = addControl(p.forms[0].doc, "Button", {
    rect: { x: 10, y: 10, width: 80, height: 24 },
    id: "c_b",
    name: "go",
  }).doc;
  doc = setCode(
    doc,
    `import "gui/toolkit" for Window
import "system/dialog" for Dialog
import "std/time" for Date
class Window1 is Window {
  go_Click() { Dialog.alert("now %(Date.now().year)") }
}
`,
  );
  return wireByName(replaceForm(p, "f_1", doc));
}

describe("startProgramHost", () => {
  test("an awaited event failure settles through the VM result without escaping rejection", async () => {
    const p = wireByName(
      replaceForm(
        blankProject(),
        "f_1",
        setCode(
          blankProject().forms[0].doc,
          `import "gui/toolkit" for Window
class Window1 is Window {
  Window_Load() {
    if (_loaded) Fiber.abort("repeat-load")
    _loaded = true
  }
}
`,
        ),
      ),
    );
    const host = await startProgramHost(p);
    try {
      expect(await host.fire("Window", "Load", { arg: null })).toBe(2);
      expect(host.vm.errors().some((error) => error.message.includes("repeat-load"))).toBe(true);
      expect(await host.settled()).toBe(0);
    } finally {
      await host.dispose();
    }
  });

  test("boots on a worker VM with a watchdog and shared fakes; close() unloads the form", async () => {
    const fakes = createFakes();
    fakes.clock.set(Date.UTC(2030, 5, 1));
    const host = await startProgramHost(project(), {
      fakes,
      thread: "worker",
      watchdog: {
        budgetMs: 2000,
        onNotResponding: (c) => {
          c.end();
        },
      },
    });
    expect(host.shown()).toEqual(["Window1"]);
    const original = host.formWindow();
    expect(original.lifecycle).toBe("mounted");
    expect(widgetKernel(original).environment).toBe(host.environment);
    expect(host.formBox("Window1")).toBe(original);
    expect(host.startupForm()).toBe("Window1");
    const formId = host.formId("Window1");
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
    expect(original.lifecycle).toBe("disposed");
    expect(await host.showForm("Window1")).toBe(0);
    expect(host.formWindow()).not.toBe(original);
    expect(host.formWindow().lifecycle).toBe("mounted");
    expect(host.shown()).toEqual(["Window1"]);
    expect(await host.settled()).toBe(0);
    await host.dispose();
  });

  for (const thread of ["main", "worker"] as const) {
    test(`${thread}: nested Load callbacks retain their own form lifetime`, async () => {
      let p = addForm(blankProject(), "f_2").project;
      p = replaceForm(
        p,
        "f_1",
        setCode(
          requireFixture(p.forms[0], "expected p.forms[0]").doc,
          `import "gui/toolkit" for Window
class Window1 is Window {
  Window_Load() { Windows.Window2.show() }
}
`,
        ),
      );
      p = replaceForm(
        p,
        "f_2",
        setCode(
          requireFixture(p.forms[1], "expected p.forms[1]").doc,
          `import "gui/toolkit" for Window
import "std/timers" for Timers
class Window2 is Window {
  Window_Load() {
    Timers.every(100) { System.print("detail tick") }
  }
}
`,
        ),
      );
      const host = await startProgramHost(wireByName(p), { thread });
      try {
        const timer = requireFixture(
          host.fakes.timers.list()[0],
          "expected host.fakes.timers.list()[0]",
        );
        expect(timer).toBeDefined();
        expect(timer.formId).toBe("f_2");
        expect(host.formWindow("Window2").lifecycle).toBe("mounted");
        expect(await host.close("Window1")).toBe(0);
        expect(host.formWindow("Window2").lifecycle).toBe("mounted");
        expect(host.fakes.timers.list()).toHaveLength(1);
        expect(await host.tick(timer.id)).toBe(0);
        expect(host.vm.output()).toBe("detail tick\n");
        expect(await host.close("Window2")).toBe(0);
        // The fake keeps its manually driven timer entry; the owned callback
        // must have been released when its form closed.
        expect(await host.tick(timer.id)).toBe(0);
        expect(host.vm.output()).toBe("detail tick\n");
      } finally {
        await host.dispose();
      }
    });
  }

  for (const thread of ["main", "worker"] as const) {
    test(`${thread}: a custom event raised from another form keeps its subscriber's owner`, async () => {
      let p = addUserControl(addForm(blankProject(), "f_2").project, "u_part").project;
      const unit = requireFixture(p.userControls[0], "expected p.userControls[0]");
      p = {
        ...p,
        userControls: [
          {
            ...unit,
            doc: setCode(
              setFormProp(unit.doc, "raises", [{ name: "Changed", params: [] }]),
              `class ${unit.doc.form.name} is UserControl {
  fire() { raise("Changed") }
}
`,
            ),
          },
        ],
      };
      let main = addControl(
        requireFixture(p.forms[0], "expected p.forms[0]").doc,
        unit.doc.form.name,
        {
          id: "c_part",
          name: "part",
          rect: { x: 0, y: 0 },
        },
      ).doc;
      main = {
        ...main,
        controls: main.controls.map((c) => ({ ...c, handlers: { Changed: "partChanged" } })),
      };
      p = replaceForm(
        p,
        "f_1",
        setCode(
          main,
          `import "gui/toolkit" for Window
import "std/timers" for Timers
class Window1 is Window {
  partChanged(e) { Timers.every(100) { System.print("main tick") } }
}
`,
        ),
      );
      p = replaceForm(
        p,
        "f_2",
        setCode(
          requireFixture(p.forms[1], "expected p.forms[1]").doc,
          `import "gui/toolkit" for Window
class Window2 is Window {
  Window_Load() { Windows.Window1.part.fire() }
}
`,
        ),
      );
      const host = await startProgramHost(wireByName(p), { thread });
      try {
        expect(await host.showForm("Window2")).toBe(0);
        const timer = requireFixture(
          host.fakes.timers.list()[0],
          "expected host.fakes.timers.list()[0]",
        );
        expect(timer).toBeDefined();
        expect(timer.formId).toBe("f_1");
        expect(await host.close("Window2")).toBe(0);
        expect(await host.tick(timer.id)).toBe(0);
        expect(host.vm.output()).toBe("main tick\n");
        expect(await host.close("Window1")).toBe(0);
        expect(await host.tick(timer.id)).toBe(0);
        expect(host.vm.output()).toBe("main tick\n");
      } finally {
        await host.dispose();
      }
    });
  }

  for (const thread of ["main", "worker"] as const) {
    test(`${thread}: Program.end disposes its sandbox without ending a simultaneous run`, async () => {
      const first = await startProgramHost(project(), { thread });
      const second = await startProgramHost(project(), { thread });
      const firstWindow = first.formWindow();
      const secondWindow = second.formWindow();
      const ended = new Promise<void>((resolve) => {
        first.environment.own(resolve);
      });
      try {
        // End owns teardown, not delivery of the enclosing interpret's reply.
        // A worker may exit before that reply reaches its caller.
        const requestedEnd = first.vm
          .interpret('import "system/program" for Program\nProgram.end()')
          .then(
            (rc) => ({ rc }),
            (error: unknown) => ({ error }),
          );
        await ended;
        const outcome = await requestedEnd;
        if ("error" in outcome) {
          expect(outcome.error).toBeInstanceOf(Error);
          expect(outcome.error).toHaveProperty("message", "wren: VM disposed");
        } else expect(outcome.rc).toBe(0);
        expect(firstWindow.lifecycle).toBe("disposed");
        expect(first.environment.disposed).toBe(true);
        expect(secondWindow.lifecycle).toBe("mounted");
        expect(second.environment.disposed).toBe(false);
        expect(await second.click("go")).toBe(0);
        expect(second.fakes.dialogs.shown()).toHaveLength(1);
      } finally {
        await first.dispose();
        await second.dispose();
      }
    });
  }

  test("ending the sandbox disposes a loaded form that was never shown", async () => {
    const host = await startProgramHost(addForm(blankProject(), "f_2").project);
    try {
      expect(await host.vm.interpret("Windows.Window2.load()")).toBe(0);
      const unshown = host.formWindow("Window2");
      expect(unshown.lifecycle).toBe("detached");
      expect(unshown.isVisible()).toBe(false);
      await host.dispose();
      expect(unshown.lifecycle).toBe("disposed");
    } finally {
      await host.dispose();
    }
  });

  test("stopBeforeLoad boots through the bound rows and stops: no Load, never shown", async () => {
    const withLoad = () =>
      wireByName(
        replaceForm(
          blankProject(),
          "f_1",
          setCode(
            blankProject().forms[0].doc,
            `import "gui/toolkit" for Window
class Window1 is Window {
  Window_Load() { System.print("loaded") }
}
`,
          ),
        ),
      );
    const stopped = await startProgramHost(withLoad(), {
      startup: { form: "Window1" },
      stopBeforeLoad: true,
    });
    expect(stopped.vm.output()).toBe("");
    expect(stopped.shown()).toEqual([]);
    await stopped.dispose();
    const normal = await startProgramHost(withLoad(), { startup: { form: "Window1" } });
    expect(normal.vm.output()).toBe("loaded\n");
    expect(normal.shown()).toEqual(["Window1"]);
    await normal.dispose();
  });

  test("a bound formula that aborts fails the start with its own message, and is told to onBindingFailed", async () => {
    let doc = addControl(blankProject().forms[0].doc, "Text", {
      rect: { x: 1, y: 1 },
      id: "c_t",
      name: "status",
    }).doc;
    doc = setBind(doc, "c_t", "text", { formula: 'Fiber.abort("kaboom")' });
    const p = wireByName(replaceForm(blankProject(), "f_1", setCode(doc, FORM_CODE)));
    const failed: [string, string][] = [];
    let message = "";
    try {
      await startProgramHost(p, { onBindingFailed: (f, l) => failed.push([f, l]) });
    } catch (e) {
      message = (e as Error).message;
    }
    expect(failed).toEqual([["f_1", "status.Text"]]);
    expect(message).toContain("kaboom");
    expect(message).not.toContain("bindingFailed");
  });

  test("onVmReady fires once the VM is up, before any of the project's code runs", async () => {
    const fakes = createFakes();
    const p = wireByName(
      replaceForm(blankProject(), "f_1", setCode(blankProject().forms[0].doc, FORM_CODE)),
    );
    const withModule = {
      ...p,
      modules: [
        {
          id: "m_1",
          name: "Probe",
          code: 'import "system/files" for Files\nclass Probe {}\nFiles.writeText("/Home/Documents/p.txt", "ran")\n',
        },
      ],
    };
    const seen: boolean[] = [];
    const host = await startProgramHost(withModule, {
      fakes,
      onVmReady: () => void seen.push(fakes.files.exists("/Home/Documents/p.txt")),
    });
    expect(seen).toEqual([false]);
    expect(fakes.files.exists("/Home/Documents/p.txt")).toBe(true);
    await host.dispose();
  });

  test("stopBeforeLoad without a startup form throws rather than being ignored", async () => {
    {
      expect(startProgramHost(project(), { stopBeforeLoad: true })).rejects.toThrow(/startup/);
      await Promise.resolve();
    }
  });

  test("a handler that never yields is ended by the watchdog and reported as the interpret's failure", async () => {
    const p = wireByName(
      replaceForm(
        blankProject(),
        "f_1",
        setCode(
          blankProject().forms[0].doc,
          `import "gui/toolkit" for Window
class Window1 is Window {
  Window_Click() {
    while (true) {}
  }
}
`,
        ),
      ),
    );
    const host = await startProgramHost(p, {
      thread: "worker",
      watchdog: {
        budgetMs: 300,
        onNotResponding: (c) => {
          c.end();
        },
      },
    });
    expect(await host.fire("Window", "Click")).not.toBe(0);
    await host.dispose();
  }, 10000);

  test("End during an early timer reports once and leaves the form receiving events", async () => {
    let doc = addControl(blankProject().forms[0].doc, "Button", {
      rect: { x: 10, y: 10, width: 80, height: 24 },
      id: "c_go",
      name: "go",
    }).doc;
    doc = setCode(
      doc,
      `import "gui/toolkit" for Window
import "std/time" for Time
import "std/timers" for Timers
class Window1 is Window {
  Window_Load() {
    Timers.after(1000) {
      System.print("timer entered")
      while (true) {}
    }
  }
  go_Click() {
    System.print("sleeping")
    Time.sleep(500)
  }
  Window_Click() { System.print("later") }
}
`,
    );
    // This checks End during the early timer, not how quickly Form.show boots
    // on a loaded runner. Hold the budget until the timer's loop actually runs.
    const clock = heldClock();
    let reports = 0;
    const host = await startProgramHost(wireByName(replaceForm(blankProject(), "f_1", doc)), {
      watchdog: {
        budgetMs: 50,
        timers: clock.timers,
        onNotResponding(control) {
          reports++;
          control.end();
        },
      },
    });
    try {
      const clicking = host.click("go");
      for (let i = 0; i < 1000 && !host.parked(); i++)
        await new Promise((resolve) => setTimeout(resolve, 1));
      expect(host.parked()).toBe(true);
      const timer = host.fakes.timers.list()[0];
      expect(timer).toBeDefined();
      const ticking = host.tick(requireFixture(timer, "timer").id);
      for (
        let i = 0;
        i < 1000 && (!host.vm.output().includes("timer entered\n") || clock.armedMs() === null);
        i++
      )
        await new Promise((resolve) => setTimeout(resolve, 1));
      expect(host.vm.output()).toContain("timer entered\n");
      expect(clock.armedMs()).toBe(50);
      expect(reports).toBe(0);
      clock.expire();
      await Promise.all([clicking, ticking]);
      expect(reports).toBe(1);
      expect(clock.armedMs()).toBeNull();
      expect(host.vm.errors().filter((error) => error.message === WATCHDOG_MESSAGE)).toHaveLength(
        1,
      );
      await host.fire("Window", "Click");
      expect(host.vm.output()).toContain("later\n");
    } finally {
      await host.dispose();
    }
  }, 10000);

  test("a project that fails to start leaves no timer host or VM behind", async () => {
    const fakes = createFakes();
    const p = wireByName(
      replaceForm(
        blankProject(),
        "f_1",
        setCode(
          blankProject().forms[0].doc,
          `import "gui/toolkit" for Window
import "std/timers" for Timers
class Window1 is Window {
  Window_Load() {
    Timers.after(10) { System.print("late") }
    Fiber.abort("no")
  }
}
`,
        ),
      ),
    );
    {
      expect(startProgramHost(p, { fakes })).rejects.toThrow("start failed");
      await Promise.resolve();
    }
    // The timer the Load armed went with the host.
    expect(fakes.timers.list()).toEqual([]);
    const broken = replaceForm(
      blankProject(),
      "f_1",
      setCode(blankProject().forms[0].doc, "class Window1 is {"),
    );
    {
      expect(startProgramHost(broken, { fakes })).rejects.toThrow("did not compile");
      await Promise.resolve();
    }
  });

  test("the program's windows are shown in its own environment, never the desktop's", async () => {
    // A desktop is up, with a window host that records what it shows.
    const desktop = recordingEnvironment();
    const uninstall = installDesktopEnvironment(desktop.environment);
    try {
      const p = wireByName(
        replaceForm(
          blankProject(),
          "f_1",
          setCode(
            blankProject().forms[0].doc,
            `import "gui/toolkit" for Window
class Window1 is Window {
  Window_Click() { Window.new().title("Mine").show() }
}
`,
          ),
        ),
      );
      const host = await startProgramHost(p);
      // Another program's window, shown on the desktop, is the desktop's.
      // This test leaves the window open until desktop disposal; show settles on close.
      void new Window()
        .title("Theirs")
        .show(null, undefined, undefined, undefined, desktop.environment);
      expect(desktop.windows.presented.map((w) => w.request.title)).toEqual(["Theirs"]);
      // The program's own is the host's, and never reaches the desktop.
      expect(await host.fire("Window", "Click")).toBe(0);
      expect(host.windows.map((w) => w.request.title)).toEqual(["Mine"]);
      expect(desktop.windows.presented.map((w) => w.request.title)).toEqual(["Theirs"]);
      await host.dispose();
    } finally {
      uninstall();
      desktop.environment.dispose();
    }
  });

  test("its forms and windows are mounted in its sandbox: the fake's files, never the desktop", async () => {
    const desktop = installSpiedDesktop();
    try {
      const withButton = addControl(blankProject().forms[0].doc, "Button", {
        rect: { x: 10, y: 10, width: 80, height: 24 },
        name: "go",
      }).doc;
      const p = wireByName(
        replaceForm(
          blankProject(),
          "f_1",
          setCode(
            withButton,
            `import "gui/toolkit" for Window, Box
import "gui/layout" for SplitView
import "gui/pictures" for Image
import "gui/lists" for FileList
class Window1 is Window {
  Window_Click() {
    var split = SplitView.new(Box.new(), Box.new(), {"persistKey": "probe", "persistShown": true})
    var list = FileList.new("/Home/Documents")
    Window.new().title("Mine").children([split, list, Image.new().file("/Home/Documents/a.png")]).show()
    split.showB(false)
  }
}
`,
          ),
        ),
      );
      const host = await startProgramHost(p, {
        files: new Map([["/Home/Documents/a.png", "PNG"]]),
      });
      // The form's controls are in the sandbox: they have its services.
      const control = widgetKernel(host.widget("go"));
      expect(control.hostServices?.files).toBeDefined();
      expect(control.hostServices?.dockFloat).toBeUndefined();
      // Measured as a code-built window's widgets are: an empty box, no error.
      expect(host.widget("go").measure().width).toBe(0);
      expect(await host.fire("Window", "Click")).toBe(0);
      const shown = host.windows.at(0);
      expect(shown?.request.title).toBe("Mine");
      // Mounted in the sandbox, which reads the fake's files and keeps the
      // split's state.
      const services = requireFixture(
        widgetKernel(shown.window).hostServices,
        "program-host.test.ts:333: expected widgetKernel(shown.window).hostServices",
      );
      expect(services.widgetState?.read("yore-splitter.probe.showB")).toBe("0");
      expect(
        await requireFixture(
          services.files,
          "program-host.test.ts:335: expected services.files",
        ).fileUrl("/Home/Documents/a.png"),
      ).toBe("data:image/png;base64,UE5H");
      expect(
        await requireFixture(
          services.files,
          "program-host.test.ts:338: expected services.files",
        ).listFolder("/Home/Documents"),
      ).toEqual([{ name: "a.png", type: "png" }]);
      expect(desktop.touched()).toEqual([]);
      await host.dispose();
    } finally {
      desktop.dispose();
    }
  });

  test("floating surfaces the program opens are mounted in its sandbox", async () => {
    const desktop = installSpiedDesktop();
    try {
      const withButton = addControl(blankProject().forms[0].doc, "Button", {
        rect: { x: 10, y: 10, width: 80, height: 24 },
        name: "go",
      }).doc;
      const p = wireByName(
        replaceForm(
          blankProject(),
          "f_1",
          setCode(
            withButton,
            `import "gui/toolkit" for Toolkit, Text, Window
import "gui/floating" for Surface, Popover
class Window1 is Window {
  Window_Click() {
    var anchor = Text.new("anchor")
    Window.new().title("A").children([anchor]).show()
    var at = {"left": 0, "top": 0, "right": 1, "bottom": 1}
    Surface.new().open()
    Toolkit.openPopover({"anchor": at, "content": Text.new("p")})
    Popover.new({"anchor": at, "content": Text.new("o")}).openOverlay()
    Toolkit.openListbox({"anchor": anchor})
    Toolkit.openQuickOpen({"anchor": at, "items": [], "placeholder": "Go"})
  }
}
`,
          ),
        ),
      );
      const host = await startProgramHost(p, { refuseUnfaked: "desktop" });
      const before = host.environment.mountedRoots;
      expect(await host.fire("Window", "Click")).toBe(0);
      // The window, and five floating surfaces, each a root of the sandbox.
      expect(host.environment.mountedRoots).toBe(before + 6);
      expect(desktop.renderer.mounts).toEqual([]);
      expect(desktop.touched()).toEqual([]);
      await host.dispose();
    } finally {
      desktop.dispose();
    }
  });

  test("a sandbox whose teardown fails still ends the VM, and never hides a start error", async () => {
    // oxlint-disable-next-line typescript/unbound-method -- Capture the original method for restoration and explicit receiver invocation below.
    const dispose = UiEnvironment.prototype.dispose;
    UiEnvironment.prototype.dispose = function (this: UiEnvironment) {
      dispose.call(this);
      throw new AggregateError([new Error("boom")], "UI environment teardown failed");
    };
    const warn = console.warn;
    console.warn = () => {};
    try {
      // A start that fails reports its own error.
      const failing = wireByName(
        replaceForm(
          blankProject(),
          "f_1",
          setCode(
            blankProject().forms[0].doc,
            `import "gui/toolkit" for Window
class Window1 is Window {
  Window_Load() { Fiber.abort("load broke") }
}
`,
          ),
        ),
      );
      {
        expect(startProgramHost(failing)).rejects.toThrow("start failed");
        await Promise.resolve();
      }
      // A running program's dispose still ends its VM.
      const host = await startProgramHost(project());
      await host.dispose();
      {
        expect(host.vm.interpret('System.print("alive")')).rejects.toThrow();
        await Promise.resolve();
      }
    } finally {
      UiEnvironment.prototype.dispose = dispose;
      console.warn = warn;
    }
  });

  test("a start refused for its options or an unknown startup form puts nothing in place", async () => {
    {
      expect(startProgramHost(project(), { startup: { form: "Nope" } })).rejects.toThrow(
        "no form Nope",
      );
      await Promise.resolve();
    }
    {
      expect(
        startProgramHost(project(), {
          stepInto: true,
          debug: { breakpoints: () => new Map(), onPause: () => {} },
        }),
      ).rejects.toThrow("stepInto and debug are exclusive");
      await Promise.resolve();
    }
  });

  test("hosts that end out of order each end cleanly", async () => {
    const first = await startProgramHost(project());
    const second = await startProgramHost(project());
    // The first ends while the second still runs.
    await first.dispose();
    expect(await second.fire("c_b", "Click")).toBe(0);
    await second.dispose();
  });

  test("an abort ends a host whose startup is parked, and one already running", async () => {
    let entered!: () => void;
    const parkedInHostCall = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const fakes = createFakes({
      apps: () => {
        entered();
        return new Promise(() => {});
      },
    });
    const parked = wireByName(
      replaceForm(
        blankProject(),
        "f_1",
        setCode(
          blankProject().forms[0].doc,
          `import "gui/toolkit" for Window
import "std/timers" for Timers
import "system/scripting/apps" for Apps
class Window1 is Window {
  Window_Load() {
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
    await parkedInHostCall;
    // Still parked in the Load's host call.
    expect(settled).toBe(false);
    lifetime.abort();
    {
      expect(booting).rejects.toThrow("the program was ended before it started");
      await Promise.resolve();
    }
    // Its timer and its timer host went with it: a timer made now is no form's.
    expect(fakes.timers.list()).toEqual([]);
    fakes.timers.make("after", 10, null);
    expect(fakes.timers.list()[0].formId).toBeNull();

    // Aborted before it starts: nothing is put in place.
    const early = new AbortController();
    early.abort();
    {
      expect(startProgramHost(project(), { signal: early.signal })).rejects.toThrow(
        "the program was ended before it started",
      );
      await Promise.resolve();
    }

    // Running: the abort disposes it.
    const running = new AbortController();
    const host = await startProgramHost(project(), { signal: running.signal });
    expect(host.shown()).toEqual(["Window1"]);
    running.abort();
    await host.dispose();
  }, 10000);

  test("formSnapshot: the window colour, each Canvas frame and Shape at its place, hidden ones left out", async () => {
    const p = blankProject();
    let doc = addControl(p.forms[0].doc, "Box", {
      rect: { x: 100, y: 50, width: 120, height: 80 },
      id: "c_box",
      name: "panel",
    }).doc;
    doc = addControl(doc, "Canvas", {
      rect: { x: 5, y: 6, width: 40, height: 30 },
      id: "c_cv",
      name: "board",
      parent: "c_box",
    }).doc;
    doc = addControl(doc, "Shape", {
      rect: { x: 10, y: 10, width: 20, height: 20 },
      id: "c_sh",
      name: "dot",
    }).doc;
    doc = addControl(doc, "Shape", {
      rect: { x: 60, y: 10, width: 20, height: 20 },
      id: "c_gone",
      name: "gone",
    }).doc;
    doc = setCode(
      doc,
      `import "gui/toolkit" for Window
import "gui/drawing" for Paint
class Window1 is Window {
  Window_Load() { gone.visible = false }
  board_Paint(e) { e.painter.drawCircle(1, 2, 3, Paint.new()) }
}
`,
    );
    const host = await startProgramHost(wireByName(replaceForm(p, "f_1", doc)), {
      thread: "worker",
      watchdog: {
        budgetMs: 2000,
        onNotResponding: (c) => {
          c.end();
        },
      },
    });
    try {
      const frame = await host.formSnapshot("Window1");
      expect([frame.width, frame.height]).toEqual([doc.form.width, doc.form.height]);
      const ops = frame.commands.map((c) =>
        c.op === "translate" ? `translate ${String(c.x)},${String(c.y)}` : c.op,
      );
      // The form's own colour (none set: the window colour).
      expect(frame.commands[0]).toEqual({ op: "clear", color: "window" });
      // In the designed order: the Box's Canvas at the Box's place plus its
      // own, then the Shape on the form (its rectangle at 20×20); the hidden
      // Shape not at all.
      expect(ops.filter((op) => op.startsWith("translate"))).toEqual([
        "translate 105,56",
        "translate 10,10",
      ]);
      const shape = frame.commands.find((c) => c.op === "drawRect");
      expect(shape).toMatchObject({ width: 19, height: 19 });
      expect(frame.commands.find((c) => c.op === "drawCircle")).toMatchObject({
        x: 1,
        y: 2,
        radius: 3,
      });
      expect(frame.commands.filter((c) => c.op === "clipRect")).toMatchObject([
        { x: 0, y: 0, width: 40, height: 30 },
        { x: 0, y: 0, width: 20, height: 20 },
      ]);
    } finally {
      await host.dispose();
    }
  });
  test("formSnapshot: the form's backColor (a theme colour stays a token); a fixed-backing Canvas scaled to its box", async () => {
    const p = blankProject();
    let doc = setFormProp(p.forms[0].doc, "backColor", "accent");
    doc = addControl(doc, "Canvas", {
      rect: { x: 0, y: 0, width: 80, height: 60 },
      id: "c_cv",
      name: "board",
    }).doc;
    doc = setCode(
      doc,
      `import "gui/toolkit" for Window
import "gui/drawing" for Paint
class Window1 is Window {
  Window_Load() { board.backing(40, 30) }
  board_Paint(e) { e.painter.drawCircle(1, 2, 3, Paint.new()) }
}
`,
    );
    const host = await startProgramHost(wireByName(replaceForm(p, "f_1", doc)), {
      thread: "worker",
      watchdog: {
        budgetMs: 2000,
        onNotResponding: (c) => {
          c.end();
        },
      },
    });
    try {
      const frame = await host.formSnapshot("Window1");
      expect(frame.commands[0]).toEqual({ op: "clear", color: "accent" });
      expect(frame.commands.find((c) => c.op === "scale")).toMatchObject({ x: 2, y: 2 });
      expect(frame.commands.find((c) => c.op === "drawCircle")).toMatchObject({ radius: 3 });
    } finally {
      await host.dispose();
    }
  });

  test("formSnapshot refuses a form with no Canvas or Shape: it would match whatever its other controls show", async () => {
    const host = await startProgramHost(project(), {
      thread: "worker",
      watchdog: {
        budgetMs: 2000,
        onNotResponding: (c) => {
          c.end();
        },
      },
    });
    try {
      {
        expect(host.formSnapshot("Window1")).rejects.toThrow(
          'Window1 has nothing a snapshot can draw: only a Canvas or a Shape is drawn. Snapshot a Canvas instead: Snapshot.of(form.paint("canvas1")).',
        );
        await Promise.resolve();
      }
    } finally {
      await host.dispose();
    }
  });
});

describe("startProgramHost with debug", () => {
  function waitingTimerProject() {
    const p = blankProject();
    let doc = addControl(p.forms[0].doc, "Button", {
      rect: { x: 10, y: 10, width: 80, height: 24 },
      id: "c_go",
      name: "go",
    }).doc;
    doc = setCode(
      doc,
      `import "gui/toolkit" for Window
import "std/time" for Time
import "std/timers" for Timers
class Window1 is Window {
  Window_Load() {
    Timers.after(1000) {
      Fiber.abort("tick failed")
    }
  }
  go_Click() {
    var f = Fiber.new {
      System.print("sleeping")
      Time.sleep(2000)
      System.print("woke")
      return null
    }
    System.print("try: %(f.try())")
    System.print("after")
  }
}
`,
    );
    return wireByName(replaceForm(p, "f_1", doc));
  }

  // Lines of Window1's own code: go_Click's body is 4–6, bad_Click is 8.
  function debugProject() {
    const p = blankProject();
    let doc = p.forms[0].doc;
    for (const [id, name, y] of [
      ["c_go", "go", 10],
      ["c_bad", "bad", 40],
    ] as const)
      doc = addControl(doc, "Button", { rect: { x: 10, y, width: 80, height: 24 }, id, name }).doc;
    doc = setCode(
      doc,
      `import "gui/toolkit" for Window
class Window1 is Window {
  go_Click() {
    var n = 41
    n = n + 1
    System.print(n)
  }
  bad_Click() { null.count }
}
`,
    );
    return wireByName(replaceForm(p, "f_1", doc));
  }

  test("a breakpoint in a handler stops in the form's lines with its locals; a step stays in the form; continue finishes it", async () => {
    const stops: { reason: string; unit: string | null; line: number; n: string | null }[] = [];
    // Counted only while stopped: a loaded host may judge ordinary boot
    // compute slow, which is not what this checks.
    let notResponding = 0;
    let stoppedNow = false;
    const host = await startProgramHost(debugProject(), {
      // A watchdog far shorter than the stop: a stopped program is not computing.
      watchdog: {
        budgetMs: 200,
        onNotResponding: () => {
          if (stoppedNow) notResponding++;
        },
      },
      debug: {
        breakpoints: () =>
          new Map([
            ["f_1", [4]],
            ["t_1", [4]],
          ]),
        onPause: (pause, debug) => {
          const frame = pause.frames.find((f) => !f.library);
          stops.push({
            reason: pause.reason,
            unit: pause.unit,
            line: pause.line,
            n: frame?.variables.find((v) => v.name === "n")?.value ?? null,
          });
          if (stops.length === 1) {
            stoppedNow = true;
            setTimeout(() => {
              stoppedNow = false;
              debug.debugger.resume("stepOver");
            }, 600);
          } else debug.debugger.resume("continue");
        },
      },
    });
    expect(host.debug).not.toBeNull();
    expect(await host.click("go")).toBe(0);
    expect(stops).toEqual([
      { reason: "breakpoint", unit: "f_1", line: 4, n: null },
      { reason: "step", unit: "f_1", line: 5, n: "41" },
    ]);
    expect(host.vm.output()).toBe("42\n");
    expect(notResponding).toBe(0);
    // Breakpoints follow setBreakpoints: none left, nothing stops.
    requireFixture(host.debug, "program-host.test.ts:735: expected host.debug").setBreakpoints(
      new Map(),
    );
    expect(await host.click("go")).toBe(0);
    expect(stops.length).toBe(2);
    await host.dispose();
  }, 20000);

  test("an error nothing catches stops at its line first; continuing fails the step", async () => {
    const stops: { reason: string; unit: string | null; line: number; message?: string }[] = [];
    const host = await startProgramHost(debugProject(), {
      debug: {
        breakpoints: () => new Map(),
        onPause: (pause, debug) => {
          stops.push({
            reason: pause.reason,
            unit: pause.unit,
            line: pause.line,
            ...(pause.message !== undefined ? { message: pause.message } : {}),
          });
          debug.debugger.resume("continue");
        },
      },
    });
    expect(await host.click("bad")).not.toBe(0);
    expect(stops).toEqual([
      { reason: "error", unit: "f_1", line: 8, message: "Null does not implement 'count'." },
    ]);
    await host.dispose();
  }, 20000);

  test("an early timer error stops on its own line despite the waiting handler's try", async () => {
    const stops: { reason: string; unit: string | null; line: number }[] = [];
    const host = await startProgramHost(waitingTimerProject(), {
      debug: {
        breakpoints: () => new Map(),
        onPause: (pause, debug) => {
          stops.push({ reason: pause.reason, unit: pause.unit, line: pause.line });
          debug.debugger.resume("continue");
        },
      },
    });
    try {
      const clicking = host.click("go");
      for (let i = 0; i < 1000 && !host.parked(); i++)
        await new Promise((resolve) => setTimeout(resolve, 1));
      expect(host.parked()).toBe(true);
      const timer = host.fakes.timers.list()[0];
      expect(timer).toBeDefined();
      const ticking = host.tick(timer.id);
      await Promise.all([clicking, ticking]);
      expect(stops).toEqual([{ reason: "error", unit: "f_1", line: 7 }]);
      expect(host.vm.output()).toBe("sleeping\nwoke\ntry: null\nafter\n");
    } finally {
      await host.dispose();
    }
  }, 20000);

  test("Step Out of an early timer returns to the waiting handler", async () => {
    const stops: { reason: string; unit: string | null; line: number }[] = [];
    const host = await startProgramHost(waitingTimerProject(), {
      debug: {
        breakpoints: () => new Map([["f_1", [7]]]),
        onPause: (pause, debug) => {
          stops.push({ reason: pause.reason, unit: pause.unit, line: pause.line });
          debug.debugger.resume(stops.length === 2 || stops.length === 3 ? "stepOut" : "continue");
        },
      },
    });
    try {
      const clicking = host.click("go");
      for (let i = 0; i < 1000 && !host.parked(); i++)
        await new Promise((resolve) => setTimeout(resolve, 1));
      expect(host.parked()).toBe(true);
      const timer = host.fakes.timers.list()[0];
      expect(timer).toBeDefined();
      const ticking = host.tick(timer.id);
      await Promise.all([clicking, ticking]);
      expect(stops).toEqual([
        { reason: "breakpoint", unit: "f_1", line: 7 },
        { reason: "error", unit: "f_1", line: 7 },
        { reason: "step", unit: "f_1", line: 14 },
        { reason: "step", unit: "f_1", line: 18 },
      ]);
      expect(host.vm.output()).toBe("sleeping\nwoke\ntry: null\nafter\n");
    } finally {
      await host.dispose();
    }
  }, 20000);
});
