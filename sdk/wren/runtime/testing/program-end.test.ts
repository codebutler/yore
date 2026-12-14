import { captureMethod } from "./capture-method.ts";
import { required as strictFixture } from "../../../std/testing/required.ts";
import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import {
  addForm,
  blankProject,
  codeOnlyProject,
  replaceForm,
  setModuleCode,
} from "../project-model.ts";
import { setCode } from "../form-model.ts";
import { wireByName } from "../test-wiring.ts";
import { startProgramHost } from "./program-host.ts";
import { ProgramSession } from "../program-session.ts";
import {
  deliverIntent,
  programSpec,
  type Program,
} from "../../../system/program/internal/program.ts";
import { until } from "../../test-vm.ts";
import { bindTestStorage } from "../../../platform/storage-test-fixture.ts";

// App state reads need storage; a test realm binds none of its own.
let releaseStorage = () => {};
beforeAll(() => {
  releaseStorage = bindTestStorage(new Map());
});
afterAll(() => {
  releaseStorage();
});

function codeProgram(body: string) {
  return setModuleCode(
    codeOnlyProject(),
    "m_main",
    `import "gui/toolkit" for Window
import "system/program" for Program
import "system/scripting/apps" for Apps
class Main {
  static form { __form }
  static allow { __allow == true }
  static allow=(value) { __allow = value }
  static run() {
    Program.onLaunch { System.print("launch heard") }
    __form = Window.new().title("Code Form")
    ${body}
    __form.show()
  }
}`,
  );
}

function twoForms(unload = "") {
  let p = addForm(blankProject(), "f_2").project;
  p = replaceForm(
    p,
    "f_1",
    setCode(
      strictFixture(p.forms[0], "expected p.forms[0]").doc,
      `import "gui/toolkit" for Window
import "system/scripting/apps" for Apps
class Window1 is Window {
  Window_Unload() {
    ${unload}
  }
}`,
    ),
  );
  return wireByName(p);
}

for (const thread of ["main", "worker"] as const) {
  for (const fails of [false, true]) {
    test(`${thread}: autonomous terminal ${fails ? "failure" : "completion"} ends its session after the first read`, async () => {
      const release = Promise.withResolvers<string>();
      let program!: Program;
      let queued = false;
      // Capture once; the spy below applies it to the actual session receiver.
      const open = captureMethod(ProgramSession.prototype, "open");
      const watching = spyOn(ProgramSession.prototype, "open").mockImplementation(function (
        this: ProgramSession,
        ...args: Parameters<typeof open>
      ) {
        program = this.program;
        const terminal = strictFixture(
          programSpec(this.program).terminal,
          "expected programSpec(this.program).terminal",
        );
        const read = terminal.readLine.bind(terminal);
        terminal.readLine = () => {
          // Arm the host's first-read notification, then let external I/O
          // complete that read without calling the driver's input()/finishMain.
          const pending = read();
          return Promise.race([pending, release.promise]);
        };
        return open.apply(this, args);
      });
      const host = await startProgramHost(
        setModuleCode(
          codeOnlyProject(),
          "m_main",
          `import "system/terminal" for Terminal
import "system/program" for Program
class Main {
  static run() {
    Program.onLaunch { System.print("callback finished") }
    Terminal.readLine()
    ${fails ? 'Fiber.abort("autonomous failure")' : 'System.print("queue callback")'}
  }
}`,
        ),
        {
          thread,
          attachTerminal: true,
          endWhenClosed: true,
          write: (text) => {
            if (!queued && text.includes("queue callback")) {
              queued = true;
              deliverIntent(program, { kind: "launch" });
            }
          },
        },
      ).finally(() => {
        watching.mockRestore();
      });
      const disposed = new Promise<void>((resolve) => {
        host.environment.own(resolve);
      });
      try {
        expect(host.fakes.terminal.waiting()).toBe(true);
        expect(host.environment.disposed).toBe(false);
        release.resolve("external input");
        await until(() => host.fakes.terminal.ended(), "autonomous terminal completion");
        // Wait for the actual lifetime boundary, including queued callbacks,
        // without a driver call running finishMain/settled on its behalf.
        await disposed;
        expect(host.environment.disposed).toBe(true);
        expect(host.fakes.terminal.exitCode()).toBe(fails ? 1 : 0);
        expect(host.fakes.terminal.error()).toBe(fails ? "autonomous failure" : null);
        if (!fails) expect(host.vm.output()).toContain("callback finished");
      } finally {
        release.resolve("external input");
        await host.dispose();
      }
    });
  }
  for (const endWhenClosed of [true, false]) {
    test(`${thread}: last close ${endWhenClosed ? "ends" : "explicitly retains"} program service delivery`, async () => {
      const host = await startProgramHost(codeProgram('System.print("ready")'), {
        thread,
        endWhenClosed,
      });
      try {
        expect(await host.closeWindow(0)).toBe(0);
        expect(host.hasEnded()).toBe(true);
        expect(host.environment.disposed).toBe(endWhenClosed);
        await host.deliver({ kind: "launch" });
        expect(host.vm.output()).toBe(endWhenClosed ? "ready\n" : "ready\nlaunch heard\n");
      } finally {
        await host.dispose();
      }
    });
  }

  test(`${thread}: a code Form's close box can cancel and then awaits its Unload`, async () => {
    const host = await startProgramHost(
      codeProgram(`__form.onCloseRequest {
      if (Main.allow) __form.close() else System.print("cancelled")
    }
    __form.onUnload { System.print("unloaded") }`),
      { thread, endWhenClosed: true },
    );
    try {
      expect(await host.closeWindow(0)).toBe(0);
      expect(host.windowOpen(0)).toBe(true);
      expect(host.environment.disposed).toBe(false);
      expect(host.vm.output()).toBe("cancelled\n");
      expect(await host.vm.interpret("Main.allow = true")).toBe(0);
      expect(await host.closeWindow(0)).toBe(0);
      expect(host.vm.output()).toBe("cancelled\nunloaded\n");
      expect(strictFixture(host.windows[0], "expected host.windows[0]").window.lifecycle).toBe(
        "disposed",
      );
      expect(host.environment.disposed).toBe(true);
    } finally {
      await host.dispose();
    }
  });

  test(`${thread}: hiding a code window retains its program until actual close`, async () => {
    const host = await startProgramHost(codeProgram(""), { thread, endWhenClosed: true });
    try {
      expect(await host.vm.interpret("Main.form.hide()")).toBe(0);
      await host.settled();
      expect(host.hasEnded()).toBe(false);
      expect(host.environment.disposed).toBe(false);
      expect(await host.vm.interpret("Main.form.show()")).toBe(0);
      expect(host.windowOpen(0)).toBe(true);
      expect(await host.closeWindow(0)).toBe(0);
      expect(host.environment.disposed).toBe(true);
    } finally {
      await host.dispose();
    }
  });

  test(`${thread}: a code Form stays mounted through its asynchronous Unload`, async () => {
    const entered = Promise.withResolvers<undefined>();
    const release = Promise.withResolvers<null>();
    const host = await startProgramHost(
      codeProgram(`__form.onUnload {
      Apps.tell("end-probe", "hold", null)
      System.print("unload finished")
    }`),
      {
        thread,
        endWhenClosed: true,
        apps: () => {
          entered.resolve(undefined);
          return release.promise;
        },
      },
    );
    const closing = host.closeWindow(0);
    try {
      await Promise.race([
        entered.promise,
        closing.then(() => {
          throw new Error("close returned without waiting for Unload");
        }),
      ]);
      expect(host.environment.disposed).toBe(false);
      expect(strictFixture(host.windows[0], "expected host.windows[0]").window.lifecycle).toBe(
        "mounted",
      );
      release.resolve(null);
      expect(await closing).toBe(0);
      expect(host.vm.output()).toBe("unload finished\n");
      expect(host.environment.disposed).toBe(true);
    } finally {
      release.resolve(null);
      await closing.catch(() => {});
      await host.dispose();
    }
  });

  test(`${thread}: pending startup can show its first window before any End check`, async () => {
    const entered = Promise.withResolvers<undefined>();
    const release = Promise.withResolvers<null>();
    let ready = false;
    const starting = startProgramHost(codeProgram('Apps.tell("end-probe", "hold", null)'), {
      thread,
      endWhenClosed: true,
      apps: () => {
        entered.resolve(undefined);
        return release.promise;
      },
    }).then((host) => {
      ready = true;
      return host;
    });
    try {
      await entered.promise;
      expect(ready).toBe(false);
      release.resolve(null);
      const host = await starting;
      expect(host.windowOpen(0)).toBe(true);
      expect(host.environment.disposed).toBe(false);
      expect(await host.closeWindow(0)).toBe(0);
      expect(host.environment.disposed).toBe(true);
    } finally {
      release.resolve(null);
      await (await starting).dispose();
    }
  });

  test(`${thread}: closing Main preserves Detail and another host`, async () => {
    const first = await startProgramHost(twoForms(), { thread, endWhenClosed: true });
    const second = await startProgramHost(twoForms(), { thread, endWhenClosed: true });
    try {
      expect(await first.showForm("Window2")).toBe(0);
      expect(await first.close("Window1")).toBe(0);
      expect(first.environment.disposed).toBe(false);
      expect(first.shown()).toEqual(["Window2"]);
      expect(await first.close("Window2")).toBe(0);
      expect(first.environment.disposed).toBe(true);
      expect(second.environment.disposed).toBe(false);
      expect(await second.vm.interpret('System.print("still alive")')).toBe(0);
      expect(second.vm.output()).toBe("still alive\n");
    } finally {
      await first.dispose();
      await second.dispose();
    }
  });

  test(`${thread}: async Unload may show the next Form before automatic End`, async () => {
    const entered = Promise.withResolvers<undefined>();
    const release = Promise.withResolvers<null>();
    const host = await startProgramHost(
      twoForms('Apps.tell("end-probe", "hold", null)\n    Windows.Window2.show()'),
      {
        thread,
        endWhenClosed: true,
        apps: () => {
          entered.resolve(undefined);
          return release.promise;
        },
      },
    );
    const closing = host.close("Window1");
    try {
      await entered.promise;
      expect(host.environment.disposed).toBe(false);
      release.resolve(null);
      expect(await closing).toBe(0);
      expect(host.shown()).toEqual(["Window2"]);
      expect(host.environment.disposed).toBe(false);
      expect(await host.close("Window2")).toBe(0);
      expect(host.environment.disposed).toBe(true);
    } finally {
      release.resolve(null);
      await closing.catch(() => {});
      await host.dispose();
    }
  });

  test(`${thread}: a held raw execution and queued work survive last-window close`, async () => {
    const entered = Promise.withResolvers<undefined>();
    const release = Promise.withResolvers<null>();
    const host = await startProgramHost(twoForms(), {
      thread,
      endWhenClosed: true,
      apps: () => {
        entered.resolve(undefined);
        return release.promise;
      },
    });
    const active = host.vm.interpret(`import "system/scripting/apps" for Apps
Apps.tell("end-probe", "hold", null)
Windows.Window2.show()`);
    await entered.promise;
    const queued = host.vm.interpret('System.print("queued after wait")');
    try {
      expect(await host.close("Window1")).toBe(0);
      expect(host.environment.disposed).toBe(false);
      release.resolve(null);
      expect(await active).toBe(0);
      expect(await queued).toBe(0);
      expect(host.shown()).toEqual(["Window2"]);
      expect(host.vm.output()).toBe("queued after wait\n");
      expect(await host.close("Window2")).toBe(0);
      expect(host.environment.disposed).toBe(true);
    } finally {
      release.resolve(null);
      await Promise.allSettled([active, queued]);
      await host.dispose();
    }
  });
}

test("an automatic End cleanup failure remains observable through explicit disposal", async () => {
  const host = await startProgramHost(codeProgram(""), { endWhenClosed: true });
  const detach = host.fakes.timers.detach.bind(host.fakes.timers);
  const failure = spyOn(host.fakes.timers, "detach").mockImplementation((owner) => {
    detach(owner);
    throw new Error("automatic cleanup failed");
  });
  try {
    await host.fakes.documents.close(
      strictFixture(host.windows[0], "expected host.windows[0]").window,
    );
    await until(() => host.environment.disposed, "automatic cleanup");
    const error = await host.dispose().then(
      () => null,
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(AggregateError);
    expect((error as AggregateError).errors.map((e: Error) => e.message)).toContain(
      "automatic cleanup failed",
    );
  } finally {
    failure.mockRestore();
    await host.dispose().catch(() => {});
  }
});
